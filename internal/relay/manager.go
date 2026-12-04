package relay

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"sort"
	"sync"
	"time"

	"star-message/internal/auth"

	"github.com/coder/websocket"
)

type wsPeer struct {
	id        uint64
	role      string
	conn      *websocket.Conn
	sendCh    chan []byte
	done      chan struct{}
	closeOnce sync.Once
}

func newWSPeer(id uint64, role string, conn *websocket.Conn) *wsPeer {
	return &wsPeer{
		id:     id,
		role:   role,
		conn:   conn,
		sendCh: make(chan []byte, MaxPendingPerPeer),
		done:   make(chan struct{}),
	}
}

func (p *wsPeer) enqueue(frame []byte) bool {
	select {
	case <-p.done:
		clear(frame)
		return false
	default:
	}
	select {
	case p.sendCh <- frame:
		return true
	case <-p.done:
		clear(frame)
		return false
	default:
		clear(frame)
		return false
	}
}

func (p *wsPeer) closeWithReason(code websocket.StatusCode, reason string) {
	p.closeOnce.Do(func() {
		close(p.done)
		_ = p.conn.Close(code, reason)
		// Drain and zeroize any unsent frames immediately.
		for {
			select {
			case buf := <-p.sendCh:
				clear(buf)
			default:
				return
			}
		}
	})
}

// Room holds strictly ephemeral in-RAM state for a single 1-to-1 encrypted session.
// No data is ever written to disk. All byte slices are explicitly zeroized on destruction.
type Room struct {
	mu sync.Mutex

	id              string
	inviteHash      [32]byte
	hasInviteHash   bool
	config          RoomConfig
	state           string
	destroyed       bool
	destroyReason   string
	inviteClaimed   bool
	createdAt       time.Time
	expiresAt       time.Time

	adminWSSecret []byte
	guestWSSecret []byte
	adminKemPK    []byte
	adminX25519PK []byte

	adminEverConnected bool
	guestEverConnected bool
	adminPeer          *wsPeer
	guestPeer          *wsPeer

	handshakeInitSeen bool
	handshakeAckSeen  bool

	pendingForAdmin [][]byte
	pendingAdminB   int
	pendingForGuest [][]byte
	pendingGuestB   int

	idleTimer       *time.Timer
	adminGraceTimer *time.Timer
	guestGraceTimer *time.Timer
}

// Manager coordinates all ephemeral rooms exclusively in memory.
type Manager struct {
	mu      sync.Mutex
	rooms   map[string]*Room
	invites map[[32]byte]string
	nextPID uint64
	nowFn   func() time.Time
}

func NewManager() *Manager {
	return &Manager{
		rooms:   make(map[string]*Room),
		invites: make(map[[32]byte]string),
		nowFn:   time.Now,
	}
}

// CreateRoom allocates a new single-use room and binds Admin's ephemeral public keys.
func (m *Manager) CreateRoom(req CreateRoomRequest) (*CreateRoomResponse, error) {
	cfg := req.Config
	if err := cfg.ValidateAndNormalize(); err != nil {
		return nil, err
	}

	kemPK, err := base64.RawURLEncoding.DecodeString(req.AdminKemPK)
	if err != nil || len(kemPK) != MLKEM1024PublicKeySize {
		clear(kemPK)
		return nil, ErrInvalidPublicKey
	}
	x25519PK, err := base64.RawURLEncoding.DecodeString(req.AdminX25519PK)
	if err != nil || len(x25519PK) != X25519PublicKeySize {
		clear(kemPK)
		clear(x25519PK)
		return nil, ErrInvalidPublicKey
	}

	roomIDBytes := make([]byte, 16)
	inviteBytes := make([]byte, 32)
	adminSecret := make([]byte, 32)
	if _, err := rand.Read(roomIDBytes); err != nil {
		return nil, fmt.Errorf("rand room id: %w", err)
	}
	if _, err := rand.Read(inviteBytes); err != nil {
		return nil, fmt.Errorf("rand invite token: %w", err)
	}
	if _, err := rand.Read(adminSecret); err != nil {
		return nil, fmt.Errorf("rand admin ws secret: %w", err)
	}

	roomID := base64.RawURLEncoding.EncodeToString(roomIDBytes)
	inviteToken := base64.RawURLEncoding.EncodeToString(inviteBytes)
	adminSecretB64 := base64.RawURLEncoding.EncodeToString(adminSecret)
	clear(roomIDBytes)
	clear(inviteBytes)

	inviteHash := sha256.Sum256([]byte(inviteToken))
	now := m.nowFn()
	expiresAt := now.Add(time.Duration(cfg.InviteTTLSeconds) * time.Second)

	room := &Room{
		id:            roomID,
		inviteHash:    inviteHash,
		hasInviteHash: true,
		config:        cfg,
		state:         StateWaitingGuest,
		createdAt:     now,
		expiresAt:     expiresAt,
		adminWSSecret: adminSecret,
		adminKemPK:    kemPK,
		adminX25519PK: x25519PK,
	}

	m.mu.Lock()
	if len(m.rooms) >= MaxRooms {
		m.mu.Unlock()
		clear(adminSecret)
		clear(kemPK)
		clear(x25519PK)
		return nil, ErrRoomLimitReached
	}
	m.rooms[roomID] = room
	m.invites[inviteHash] = roomID
	m.mu.Unlock()

	room.mu.Lock()
	room.idleTimer = time.AfterFunc(time.Duration(cfg.InviteTTLSeconds)*time.Second, func() {
		m.DestroyRoom(roomID, "idle_timeout")
	})
	// Admin should connect promptly after creating the room; if abandoned, clean up.
	room.adminGraceTimer = time.AfterFunc(InitialConnectGrace, func() {
		room.mu.Lock()
		connected := room.adminPeer != nil || room.destroyed
		room.mu.Unlock()
		if !connected {
			m.DestroyRoom(roomID, "creator_timeout")
		}
	})
	room.mu.Unlock()

	return &CreateRoomResponse{
		RoomID:        roomID,
		InviteToken:   inviteToken,
		AdminWSSecret: adminSecretB64,
		Config:        cfg,
		CreatedAtMs:   now.UnixMilli(),
		ExpiresAtMs:   expiresAt.UnixMilli(),
	}, nil
}

// ClaimInvite atomically consumes a single-use invite token and mints Guest's WS secret.
// Any subsequent attempt with the same token returns ErrInviteNotFound.
func (m *Manager) ClaimInvite(inviteToken string) (*ClaimInviteResponse, error) {
	if len(inviteToken) < 20 || len(inviteToken) > 128 {
		return nil, ErrInviteNotFound
	}
	h := sha256.Sum256([]byte(inviteToken))

	m.mu.Lock()
	roomID, ok := m.invites[h]
	if !ok {
		m.mu.Unlock()
		return nil, ErrInviteNotFound
	}
	// Atomic single-use burn BEFORE releasing manager lock.
	delete(m.invites, h)
	room := m.rooms[roomID]
	m.mu.Unlock()

	if room == nil {
		return nil, ErrInviteNotFound
	}

	guestSecret := make([]byte, 32)
	if _, err := rand.Read(guestSecret); err != nil {
		return nil, fmt.Errorf("rand guest ws secret: %w", err)
	}

	room.mu.Lock()
	if room.destroyed || room.inviteClaimed {
		room.mu.Unlock()
		clear(guestSecret)
		return nil, ErrInviteNotFound
	}
	room.inviteClaimed = true
	room.hasInviteHash = false
	clear(room.inviteHash[:])
	room.guestWSSecret = guestSecret
	room.state = StateHandshaking

	now := m.nowFn()
	room.expiresAt = now.Add(time.Duration(room.config.IdleTTLSeconds) * time.Second)
	room.resetIdleTimerLocked(m, time.Duration(room.config.IdleTTLSeconds)*time.Second)

	// Guest must establish WebSocket shortly after claiming the invite.
	room.stopTimerLocked(&room.guestGraceTimer)
	room.guestGraceTimer = time.AfterFunc(InitialConnectGrace, func() {
		room.mu.Lock()
		connected := room.guestPeer != nil || room.destroyed
		room.mu.Unlock()
		if !connected {
			m.DestroyRoom(roomID, "peer_disconnected")
		}
	})

	resp := &ClaimInviteResponse{
		RoomID:        room.id,
		GuestWSSecret: base64.RawURLEncoding.EncodeToString(guestSecret),
		AdminKemPK:    base64.RawURLEncoding.EncodeToString(room.adminKemPK),
		AdminX25519PK: base64.RawURLEncoding.EncodeToString(room.adminX25519PK),
		Config:        room.config,
		ExpiresAtMs:   room.expiresAt.UnixMilli(),
	}
	// Notify admin that the one-time invite has been claimed and handshake is starting.
	room.sendStateLocked(room.adminPeer)
	room.mu.Unlock()

	return resp, nil
}

// ListRooms returns strictly minimal operational metadata for active rooms (no message data).
func (m *Manager) ListRooms() []RoomSummary {
	m.mu.Lock()
	rooms := make([]*Room, 0, len(m.rooms))
	for _, r := range m.rooms {
		rooms = append(rooms, r)
	}
	m.mu.Unlock()

	out := make([]RoomSummary, 0, len(rooms))
	for _, r := range rooms {
		r.mu.Lock()
		if !r.destroyed {
			out = append(out, RoomSummary{
				RoomID:                 r.id,
				State:                  r.state,
				InviteClaimed:          r.inviteClaimed,
				AdminOnline:            r.adminPeer != nil,
				GuestOnline:            r.guestPeer != nil,
				CreatedAtMs:            r.createdAt.UnixMilli(),
				ExpiresAtMs:            r.expiresAt.UnixMilli(),
				IdleTTLSeconds:         r.config.IdleTTLSeconds,
				DisconnectGraceSeconds: r.config.DisconnectGraceSeconds,
			})
		}
		r.mu.Unlock()
	}

	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAtMs > out[j].CreatedAtMs
	})
	return out
}

// DestroyRoom removes the room from all registries, notifies both peers, closes sockets, and zeroizes RAM.
func (m *Manager) DestroyRoom(roomID, reason string) bool {
	m.mu.Lock()
	room, ok := m.rooms[roomID]
	if ok {
		delete(m.rooms, roomID)
	}
	m.mu.Unlock()

	if !ok || room == nil {
		return false
	}

	var inviteToDelete [32]byte
	var hadInvite bool

	room.mu.Lock()
	if room.destroyed {
		room.mu.Unlock()
		return false
	}
	room.destroyed = true
	room.state = StateDestroyed
	room.destroyReason = reason

	if room.hasInviteHash {
		inviteToDelete = room.inviteHash
		hadInvite = true
		room.hasInviteHash = false
		clear(room.inviteHash[:])
	}

	room.stopTimerLocked(&room.idleTimer)
	room.stopTimerLocked(&room.adminGraceTimer)
	room.stopTimerLocked(&room.guestGraceTimer)

	adminPeer := room.adminPeer
	guestPeer := room.guestPeer
	room.adminPeer = nil
	room.guestPeer = nil

	// Explicitly zeroize all secrets, public keys, and any transiently buffered ciphertexts.
	clear(room.adminWSSecret)
	room.adminWSSecret = nil
	clear(room.guestWSSecret)
	room.guestWSSecret = nil
	clear(room.adminKemPK)
	room.adminKemPK = nil
	clear(room.adminX25519PK)
	room.adminX25519PK = nil

	for i := range room.pendingForAdmin {
		clear(room.pendingForAdmin[i])
	}
	room.pendingForAdmin = nil
	room.pendingAdminB = 0

	for i := range room.pendingForGuest {
		clear(room.pendingForGuest[i])
	}
	room.pendingForGuest = nil
	room.pendingGuestB = 0
	room.mu.Unlock()

	if hadInvite {
		m.mu.Lock()
		delete(m.invites, inviteToDelete)
		m.mu.Unlock()
		clear(inviteToDelete[:])
	}

	// Notify both connected clients and close sockets cleanly.
	notifyDestroy := func(p *wsPeer) {
		if p == nil {
			return
		}
		frame, _ := json.Marshal(WSEnvelope{
			Type:   "destroyed",
			Reason: reason,
		})
		_ = p.enqueue(frame)
		// Allow brief flush window for the destroyed notification before closing the socket.
		time.AfterFunc(300*time.Millisecond, func() {
			p.closeWithReason(websocket.StatusNormalClosure, "session_destroyed")
		})
	}
	notifyDestroy(adminPeer)
	notifyDestroy(guestPeer)
	return true
}

// DestroyAll wipes every active room cleanly on server shutdown.
func (m *Manager) DestroyAll(reason string) {
	m.mu.Lock()
	ids := make([]string, 0, len(m.rooms))
	for id := range m.rooms {
		ids = append(ids, id)
	}
	m.mu.Unlock()

	for _, id := range ids {
		m.DestroyRoom(id, reason)
	}
}

// authenticateAndAttach validates a WS challenge-response proof and binds the connection to the room.
func (m *Manager) authenticateAndAttach(roomID, role, nonce, proof string, conn *websocket.Conn) (*Room, *wsPeer, error) {
	if role != RoleAdmin && role != RoleGuest {
		return nil, nil, ErrAuthFailed
	}

	m.mu.Lock()
	room := m.rooms[roomID]
	m.nextPID++
	pid := m.nextPID
	m.mu.Unlock()

	if room == nil {
		return nil, nil, ErrRoomNotFound
	}

	peer := newWSPeer(pid, role, conn)

	room.mu.Lock()
	if room.destroyed {
		room.mu.Unlock()
		return nil, nil, ErrRoomNotFound
	}

	var expectedSecret []byte
	if role == RoleAdmin {
		expectedSecret = room.adminWSSecret
	} else {
		if !room.inviteClaimed {
			room.mu.Unlock()
			return nil, nil, ErrAuthFailed
		}
		expectedSecret = room.guestWSSecret
	}

	if !auth.VerifyWSProof(expectedSecret, roomID, role, nonce, proof) {
		room.mu.Unlock()
		return nil, nil, ErrAuthFailed
	}

	var replaced *wsPeer
	var other *wsPeer
	var pending [][]byte

	if role == RoleAdmin {
		replaced = room.adminPeer
		room.adminPeer = peer
		room.adminEverConnected = true
		room.stopTimerLocked(&room.adminGraceTimer)
		other = room.guestPeer
		pending = room.pendingForAdmin
		room.pendingForAdmin = nil
		room.pendingAdminB = 0
	} else {
		replaced = room.guestPeer
		room.guestPeer = peer
		room.guestEverConnected = true
		room.stopTimerLocked(&room.guestGraceTimer)
		other = room.adminPeer
		pending = room.pendingForGuest
		room.pendingForGuest = nil
		room.pendingGuestB = 0
	}

	// Send auth_ok with current room state and authoritative server clock/expiry.
	authOK, _ := json.Marshal(WSEnvelope{
		Type:        "auth_ok",
		RoomID:      room.id,
		Role:        role,
		State:       room.state,
		ExpiresAtMs: room.expiresAt.UnixMilli(),
		ServerNowMs: m.nowFn().UnixMilli(),
	})
	peer.enqueue(authOK)

	// Flush any transiently buffered envelopes queued during a brief reconnect window.
	for _, msg := range pending {
		peer.enqueue(msg)
	}

	// Inform the peer about each other's online status.
	onlineTrue := true
	if other != nil {
		notifyOther, _ := json.Marshal(WSEnvelope{
			Type:     "peer_status",
			PeerRole: role,
			Online:   &onlineTrue,
		})
		other.enqueue(notifyOther)

		otherRole := RoleGuest
		if role == RoleGuest {
			otherRole = RoleAdmin
		}
		notifySelf, _ := json.Marshal(WSEnvelope{
			Type:     "peer_status",
			PeerRole: otherRole,
			Online:   &onlineTrue,
		})
		peer.enqueue(notifySelf)
	}
	room.mu.Unlock()

	if replaced != nil {
		replaced.closeWithReason(websocket.StatusNormalClosure, "replaced_by_reconnect")
	}

	return room, peer, nil
}

// handleDisconnect enforces either immediate zero-grace destruction or configurable reconnect grace.
func (m *Manager) handleDisconnect(room *Room, peer *wsPeer) {
	room.mu.Lock()
	if room.destroyed {
		room.mu.Unlock()
		return
	}

	// Ignore disconnect events from an already-replaced older connection.
	var other *wsPeer
	if peer.role == RoleAdmin {
		if room.adminPeer != peer {
			room.mu.Unlock()
			return
		}
		room.adminPeer = nil
		other = room.guestPeer
	} else {
		if room.guestPeer != peer {
			room.mu.Unlock()
			return
		}
		room.guestPeer = nil
		other = room.adminPeer
	}

	graceSec := room.config.DisconnectGraceSeconds
	roomID := room.id
	role := peer.role

	// Zero-grace policy destroys the entire room immediately on disconnect.
	if graceSec <= 0 {
		room.mu.Unlock()
		m.DestroyRoom(roomID, "peer_disconnected")
		return
	}

	// While Admin is still waiting for Guest (e.g. switching to a messenger app on mobile to send the link),
	// allow a slightly wider background-tab grace (capped by invite TTL) unless zero-grace was selected.
	effectiveGraceSec := graceSec
	if role == RoleAdmin && (room.state == StateWaitingGuest || room.state == StateHandshaking) && effectiveGraceSec < 90 {
		effectiveGraceSec = 90
		if room.config.InviteTTLSeconds < effectiveGraceSec {
			effectiveGraceSec = room.config.InviteTTLSeconds
		}
	}

	// Notify remaining peer and start bounded reconnect grace timer.
	if other != nil {
		onlineFalse := false
		notify, _ := json.Marshal(WSEnvelope{
			Type:     "peer_status",
			PeerRole: role,
			Online:   &onlineFalse,
			GraceSec: effectiveGraceSec,
		})
		other.enqueue(notify)
	}

	timerTarget := &room.adminGraceTimer
	if role == RoleGuest {
		timerTarget = &room.guestGraceTimer
	}
	room.stopTimerLocked(timerTarget)
	*timerTarget = time.AfterFunc(time.Duration(effectiveGraceSec)*time.Second, func() {
		room.mu.Lock()
		stillOffline := !room.destroyed && ((role == RoleAdmin && room.adminPeer == nil) || (role == RoleGuest && room.guestPeer == nil))
		room.mu.Unlock()
		if stillOffline {
			m.DestroyRoom(roomID, "peer_disconnected")
		}
	})
	room.mu.Unlock()
}

// relayEnvelope forwards handshake and encrypted frames strictly between the two room participants.
func (m *Manager) relayEnvelope(room *Room, sender *wsPeer, env WSEnvelope) {
	room.mu.Lock()
	if room.destroyed {
		room.mu.Unlock()
		return
	}

	switch env.Type {
	case "handshake_init":
		if sender.role != RoleGuest || room.handshakeInitSeen || len(env.Payload) == 0 {
			room.mu.Unlock()
			return
		}
		room.handshakeInitSeen = true
		room.state = StateHandshaking

	case "handshake_ack":
		if sender.role != RoleAdmin || !room.handshakeInitSeen || room.handshakeAckSeen || len(env.Payload) == 0 {
			room.mu.Unlock()
			return
		}
		room.handshakeAckSeen = true
		room.state = StateActive
		now := m.nowFn()
		room.expiresAt = now.Add(time.Duration(room.config.IdleTTLSeconds) * time.Second)
		room.resetIdleTimerLocked(m, time.Duration(room.config.IdleTTLSeconds)*time.Second)

	case "cipher":
		if len(env.Payload) == 0 {
			room.mu.Unlock()
			return
		}
		// Reset server-side idle TTL on encrypted message activity.
		// Note: clients independently enforce real-message idle timeout when cover traffic (chaff) is enabled.
		now := m.nowFn()
		room.expiresAt = now.Add(time.Duration(room.config.IdleTTLSeconds) * time.Second)
		room.resetIdleTimerLocked(m, time.Duration(room.config.IdleTTLSeconds)*time.Second)

	default:
		room.mu.Unlock()
		return
	}

	outbound, err := json.Marshal(WSEnvelope{
		Type:    env.Type,
		Role:    sender.role,
		Payload: env.Payload,
	})
	if err != nil {
		room.mu.Unlock()
		return
	}

	var target *wsPeer
	var pendingQueue *[][]byte
	var pendingBytes *int
	if sender.role == RoleAdmin {
		target = room.guestPeer
		pendingQueue = &room.pendingForGuest
		pendingBytes = &room.pendingGuestB
	} else {
		target = room.adminPeer
		pendingQueue = &room.pendingForAdmin
		pendingBytes = &room.pendingAdminB
	}

	if target != nil {
		if !target.enqueue(outbound) {
			// Target buffer saturated or closed; if peer is slow, queue if within strict bounds.
			// Outbound was already cleared by enqueue on failure, so re-marshal only if still needed.
		}
	} else {
		// Peer transiently offline during reconnect grace window; buffer strictly within bounds.
		if len(*pendingQueue) < MaxPendingPerPeer && *pendingBytes+len(outbound) <= MaxPendingBytesPerPeer {
			*pendingQueue = append(*pendingQueue, outbound)
			*pendingBytes += len(outbound)
		} else {
			clear(outbound)
		}
	}

	if env.Type == "handshake_ack" {
		room.sendStateLocked(room.adminPeer)
		room.sendStateLocked(room.guestPeer)
	}
	room.mu.Unlock()
}

func (r *Room) sendStateLocked(p *wsPeer) {
	if p == nil || r.destroyed {
		return
	}
	frame, _ := json.Marshal(WSEnvelope{
		Type:        "room_state",
		State:       r.state,
		ExpiresAtMs: r.expiresAt.UnixMilli(),
	})
	p.enqueue(frame)
}

func (r *Room) resetIdleTimerLocked(m *Manager, d time.Duration) {
	r.stopTimerLocked(&r.idleTimer)
	roomID := r.id
	r.idleTimer = time.AfterFunc(d, func() {
		m.DestroyRoom(roomID, "idle_timeout")
	})
}

func (r *Room) stopTimerLocked(t **time.Timer) {
	if *t != nil {
		(*t).Stop()
		*t = nil
	}
}

// writeLoop serializes all outbound writes to a WebSocket connection and zeroizes every buffer after send.
func (p *wsPeer) writeLoop(parentCtx context.Context) {
	pingTicker := time.NewTicker(WSPingInterval)
	defer pingTicker.Stop()

	for {
		select {
		case <-p.done:
			return
		case <-parentCtx.Done():
			p.closeWithReason(websocket.StatusGoingAway, "server_shutdown")
			return
		case msg := <-p.sendCh:
			ctx, cancel := context.WithTimeout(parentCtx, WSWriteTimeout)
			err := p.conn.Write(ctx, websocket.MessageText, msg)
			cancel()
			clear(msg)
			if err != nil {
				p.closeWithReason(websocket.StatusGoingAway, "write_failed")
				return
			}
		case <-pingTicker.C:
			ctx, cancel := context.WithTimeout(parentCtx, 10*time.Second)
			err := p.conn.Ping(ctx)
			cancel()
			if err != nil {
				p.closeWithReason(websocket.StatusGoingAway, "ping_timeout")
				return
			}
		}
	}
}
