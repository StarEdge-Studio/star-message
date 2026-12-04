package relay

import (
	"encoding/json"
	"errors"
	"time"
)

const (
	RoleAdmin = "admin"
	RoleGuest = "guest"

	StateWaitingGuest = "WAITING_GUEST"
	StateHandshaking  = "HANDSHAKING"
	StateActive       = "ACTIVE"
	StateDestroyed    = "DESTROYED"

	// Cryptographic size bounds (raw byte lengths).
	MLKEM1024PublicKeySize  = 1568
	MLKEM1024CiphertextSize = 1568
	X25519PublicKeySize     = 32
	KeyConfirmSize          = 32

	// Operational bounds to ensure strictly bounded in-memory usage.
	MaxRooms                = 256
	MaxWSMessageBytes       = 512 * 1024 // Accommodates 256 KiB padded chunk + base64 + JSON envelope.
	MaxPendingPerPeer       = 64
	MaxPendingBytesPerPeer  = 12 * 1024 * 1024
	InitialConnectGrace     = 30 * time.Second
	WSAuthTimeout           = 12 * time.Second
	WSWriteTimeout          = 15 * time.Second
	WSPingInterval          = 20 * time.Second

	MinIdleTTLSeconds       = 30
	MaxIdleTTLSeconds       = 86400
	DefaultIdleTTLSeconds   = 900
	MaxDisconnectGraceSec   = 120
	DefaultDisconnectGrace  = 30
	MinFileSizeMB           = 1
	MaxFileSizeMB           = 100
	DefaultMaxFileSizeMB    = 50
)

var (
	ErrRoomLimitReached = errors.New("maximum active ephemeral rooms reached")
	ErrInvalidConfig    = errors.New("invalid room configuration")
	ErrInvalidPublicKey = errors.New("invalid hybrid post-quantum public key")
	ErrInviteNotFound   = errors.New("invite invalid, expired, or already burned")
	ErrRoomNotFound     = errors.New("room not found or destroyed")
	ErrAuthFailed       = errors.New("participant authentication failed")
)

// RoomConfig holds admin-specified retention and transport parameters.
// None of these values contain sensitive message data.
type RoomConfig struct {
	IdleTTLSeconds         int  `json:"idleTtlSeconds"`
	InviteTTLSeconds       int  `json:"inviteTtlSeconds"`
	DisconnectGraceSeconds int  `json:"disconnectGraceSeconds"`
	MaxFileSizeMB          int  `json:"maxFileSizeMb"`
	ChaffEnabledDefault    bool `json:"chaffEnabledDefault"`
}

// ValidateAndNormalize checks bounds and fills sensible defaults.
func (c *RoomConfig) ValidateAndNormalize() error {
	if c.IdleTTLSeconds == 0 {
		c.IdleTTLSeconds = DefaultIdleTTLSeconds
	}
	if c.IdleTTLSeconds < MinIdleTTLSeconds || c.IdleTTLSeconds > MaxIdleTTLSeconds {
		return ErrInvalidConfig
	}
	if c.InviteTTLSeconds == 0 {
		c.InviteTTLSeconds = c.IdleTTLSeconds
	}
	if c.InviteTTLSeconds < MinIdleTTLSeconds || c.InviteTTLSeconds > MaxIdleTTLSeconds {
		return ErrInvalidConfig
	}
	if c.DisconnectGraceSeconds < 0 || c.DisconnectGraceSeconds > MaxDisconnectGraceSec {
		return ErrInvalidConfig
	}
	if c.MaxFileSizeMB == 0 {
		c.MaxFileSizeMB = DefaultMaxFileSizeMB
	}
	if c.MaxFileSizeMB < MinFileSizeMB || c.MaxFileSizeMB > MaxFileSizeMB {
		return ErrInvalidConfig
	}
	return nil
}

// CreateRoomRequest is submitted by the authenticated admin.
// Only public keys are sent; private keys and the invite PSK never leave the admin browser.
type CreateRoomRequest struct {
	AdminKemPK    string     `json:"adminKemPk"`    // base64url(1568 bytes)
	AdminX25519PK string     `json:"adminX25519Pk"` // base64url(32 bytes)
	Config        RoomConfig `json:"config"`
}

// CreateRoomResponse returns opaque identifiers and single-use invite token to the admin.
type CreateRoomResponse struct {
	RoomID        string     `json:"roomId"`
	InviteToken   string     `json:"inviteToken"`
	AdminWSSecret string     `json:"adminWsSecret"`
	Config        RoomConfig `json:"config"`
	CreatedAtMs   int64      `json:"createdAtMs"`
	ExpiresAtMs   int64      `json:"expiresAtMs"`
}

// ClaimInviteRequest is submitted by the guest only after explicit user confirmation.
type ClaimInviteRequest struct {
	InviteToken string `json:"inviteToken"`
}

// ClaimInviteResponse returns admin public keys and a fresh guest WebSocket secret.
type ClaimInviteResponse struct {
	RoomID        string     `json:"roomId"`
	GuestWSSecret string     `json:"guestWsSecret"`
	AdminKemPK    string     `json:"adminKemPk"`
	AdminX25519PK string     `json:"adminX25519Pk"`
	Config        RoomConfig `json:"config"`
	ExpiresAtMs   int64      `json:"expiresAtMs"`
}

// RoomSummary exposes strictly minimal, non-sensitive metadata for the admin console.
type RoomSummary struct {
	RoomID                 string `json:"roomId"`
	State                  string `json:"state"`
	InviteClaimed          bool   `json:"inviteClaimed"`
	AdminOnline            bool   `json:"adminOnline"`
	GuestOnline            bool   `json:"guestOnline"`
	CreatedAtMs            int64  `json:"createdAtMs"`
	ExpiresAtMs            int64  `json:"expiresAtMs"`
	IdleTTLSeconds         int    `json:"idleTtlSeconds"`
	DisconnectGraceSeconds int    `json:"disconnectGraceSeconds"`
}

// WSEnvelope is the top-level JSON frame on /api/ws.
// Encrypted payloads remain completely opaque to the relay.
type WSEnvelope struct {
	Type string `json:"type"`

	// Auth handshake fields
	Nonce  string `json:"nonce,omitempty"`
	RoomID string `json:"roomId,omitempty"`
	Role   string `json:"role,omitempty"`
	Proof  string `json:"proof,omitempty"`

	// Status & lifecycle fields
	State       string `json:"state,omitempty"`
	Reason      string `json:"reason,omitempty"`
	Online      *bool  `json:"online,omitempty"`
	GraceSec    int    `json:"graceSeconds,omitempty"`
	ExpiresAtMs int64  `json:"expiresAtMs,omitempty"`
	PeerRole    string `json:"peerRole,omitempty"`
	ServerNowMs int64  `json:"serverNowMs,omitempty"`

	// Opaque E2EE handshake or ciphertext payload forwarded verbatim to peer.
	Payload json.RawMessage `json:"payload,omitempty"`
}
