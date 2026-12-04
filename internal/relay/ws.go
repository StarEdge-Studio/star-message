package relay

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"

	"github.com/coder/websocket"
)

// ServeWS upgrades an HTTP connection to WebSocket, executes a fresh challenge-response
// HMAC-SHA-512 authentication over the socket (keeping all secrets out of URLs/logs),
// and relays opaque encrypted frames between the two session participants.
func (m *Manager) ServeWS(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		// Same-origin enforcement is default in coder/websocket; allow dev proxy only if explicitly configured via Origin matching.
		CompressionMode: websocket.CompressionDisabled, // Disable WS permessage-deflate to prevent CRIME/BREACH compression side-channels!
	})
	if err != nil {
		return
	}
	conn.SetReadLimit(MaxWSMessageBytes)

	// Step 1: Send random 256-bit challenge nonce.
	nonceRaw := make([]byte, 32)
	if _, err := rand.Read(nonceRaw); err != nil {
		_ = conn.Close(websocket.StatusInternalError, "entropy_error")
		return
	}
	nonce := base64.RawURLEncoding.EncodeToString(nonceRaw)
	clear(nonceRaw)

	challengeFrame, err := json.Marshal(WSEnvelope{
		Type:        "challenge",
		Nonce:       nonce,
		ServerNowMs: m.nowFn().UnixMilli(),
	})
	if err != nil {
		_ = conn.Close(websocket.StatusInternalError, "marshal_error")
		return
	}

	authCtx, authCancel := context.WithTimeout(r.Context(), WSAuthTimeout)
	err = conn.Write(authCtx, websocket.MessageText, challengeFrame)
	clear(challengeFrame)
	if err != nil {
		authCancel()
		_ = conn.Close(websocket.StatusPolicyViolation, "challenge_failed")
		return
	}

	// Step 2: Read client challenge-response authentication frame.
	msgType, rawAuth, err := conn.Read(authCtx)
	authCancel()
	if err != nil || msgType != websocket.MessageText {
		clear(rawAuth)
		_ = conn.Close(websocket.StatusPolicyViolation, "auth_timeout")
		return
	}

	var authEnv WSEnvelope
	err = json.Unmarshal(rawAuth, &authEnv)
	clear(rawAuth)
	if err != nil || authEnv.Type != "auth" {
		_ = conn.Close(websocket.StatusPolicyViolation, "invalid_auth_frame")
		return
	}

	room, peer, err := m.authenticateAndAttach(authEnv.RoomID, authEnv.Role, nonce, authEnv.Proof, conn)
	if err != nil {
		errFrame, _ := json.Marshal(WSEnvelope{
			Type:   "auth_error",
			Reason: err.Error(),
		})
		writeCtx, cancel := context.WithTimeout(context.Background(), WSWriteTimeout)
		_ = conn.Write(writeCtx, websocket.MessageText, errFrame)
		cancel()
		clear(errFrame)
		_ = conn.Close(websocket.StatusPolicyViolation, "auth_rejected")
		return
	}

	// Step 3: Spawn serialized writer loop and process incoming frames until exit/destroy/disconnect.
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go peer.writeLoop(ctx)

	explicitDestroy := false
	defer func() {
		peer.closeWithReason(websocket.StatusNormalClosure, "closed")
		if !explicitDestroy {
			m.handleDisconnect(room, peer)
		}
	}()

	for {
		mType, raw, err := conn.Read(ctx)
		if err != nil {
			clear(raw)
			return
		}
		if mType != websocket.MessageText {
			clear(raw)
			continue
		}

		var env WSEnvelope
		err = json.Unmarshal(raw, &env)
		clear(raw)
		if err != nil {
			continue
		}

		switch env.Type {
		case "destroy":
			explicitDestroy = true
			reason := "peer_exit"
			if env.Reason == "idle_timeout" {
				reason = "idle_timeout"
			} else if env.Reason == "handshake_failed" {
				reason = "handshake_failed"
			}
			m.DestroyRoom(room.id, reason)
			return

		case "handshake_init", "handshake_ack", "cipher":
			m.relayEnvelope(room, peer, env)

		case "ping":
			pong, _ := json.Marshal(WSEnvelope{
				Type:        "pong",
				ServerNowMs: m.nowFn().UnixMilli(),
			})
			peer.enqueue(pong)
		}
	}
}
