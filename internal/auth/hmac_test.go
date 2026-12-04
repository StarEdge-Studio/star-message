package auth

import (
	"bytes"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"
)

func TestAdminHMACVerifyAndReplayProtection(t *testing.T) {
	a, gen, err := NewAdminAuth("test-super-secret-key-2026")
	if err != nil {
		t.Fatalf("NewAdminAuth error: %v", err)
	}
	if gen != "" {
		t.Fatalf("expected empty generated secret when explicit secret given")
	}
	defer a.Zeroize()

	now := time.Now()
	a.nowFn = func() time.Time { return now }

	body := []byte(`{"hello":"world"}`)
	ts := strconv.FormatInt(now.UnixMilli(), 10)
	nonce := "nonce-unique-1234567890"
	sig := SignRequest([]byte("test-super-secret-key-2026"), http.MethodPost, "/api/admin/rooms", ts, nonce, body)

	req := httptest.NewRequest(http.MethodPost, "/api/admin/rooms", bytes.NewReader(body))
	req.RemoteAddr = "127.0.0.1:45678"
	req.Header.Set(HeaderTimestamp, ts)
	req.Header.Set(HeaderNonce, nonce)
	req.Header.Set(HeaderSignature, sig)

	if err := a.VerifyRequest(req, body); err != nil {
		t.Fatalf("expected valid signed request, got %v", err)
	}

	// Replaying the exact same request/nonce must fail.
	if err := a.VerifyRequest(req, body); err != ErrNonceReplay {
		t.Fatalf("expected ErrNonceReplay on replay, got %v", err)
	}

	// Tampering with body must fail signature check.
	req2 := httptest.NewRequest(http.MethodPost, "/api/admin/rooms", bytes.NewReader([]byte(`{"hello":"tampered"}`)))
	req2.RemoteAddr = "127.0.0.1:45678"
	req2.Header.Set(HeaderTimestamp, ts)
	req2.Header.Set(HeaderNonce, "nonce-unique-0987654321")
	req2.Header.Set(HeaderSignature, sig)
	if err := a.VerifyRequest(req2, []byte(`{"hello":"tampered"}`)); err != ErrInvalidSig {
		t.Fatalf("expected ErrInvalidSig on body mismatch, got %v", err)
	}

	// Clock skew beyond 60s must fail.
	oldTS := strconv.FormatInt(now.Add(-90*time.Second).UnixMilli(), 10)
	oldNonce := "nonce-old-1234567890"
	oldSig := SignRequest([]byte("test-super-secret-key-2026"), http.MethodPost, "/api/admin/rooms", oldTS, oldNonce, body)
	req3 := httptest.NewRequest(http.MethodPost, "/api/admin/rooms", bytes.NewReader(body))
	req3.RemoteAddr = "127.0.0.1:45678"
	req3.Header.Set(HeaderTimestamp, oldTS)
	req3.Header.Set(HeaderNonce, oldNonce)
	req3.Header.Set(HeaderSignature, oldSig)
	if err := a.VerifyRequest(req3, body); err != ErrClockSkew {
		t.Fatalf("expected ErrClockSkew, got %v", err)
	}
}

func TestWSProofVerification(t *testing.T) {
	secret := []byte("0123456789abcdef0123456789abcdef")
	proof := ComputeWSProof(secret, "room-1", "admin", "nonce-abc")
	proofB64 := base64.RawURLEncoding.EncodeToString(proof)

	if !VerifyWSProof(secret, "room-1", "admin", "nonce-abc", proofB64) {
		t.Fatal("expected valid WS proof")
	}
	if VerifyWSProof(secret, "room-1", "guest", "nonce-abc", proofB64) {
		t.Fatal("expected role mismatch to fail")
	}
	if VerifyWSProof(secret, "room-1", "admin", "nonce-other", proofB64) {
		t.Fatal("expected nonce mismatch to fail")
	}
}

func TestAdminRateLimitWithTrustedProxyHeader(t *testing.T) {
	a, _, err := NewAdminAuth("proxy-rate-secret")
	if err != nil {
		t.Fatalf("NewAdminAuth: %v", err)
	}
	defer a.Zeroize()
	a.SetClientIPHeader("X-Forwarded-For")

	now := time.Now()
	a.nowFn = func() time.Time { return now }

	// Exhaust failures for client A behind shared reverse proxy 127.0.0.1.
	for range maxAuthFailPerMin {
		req := httptest.NewRequest(http.MethodPost, "/panel/api/verify", nil)
		req.RemoteAddr = "127.0.0.1:50001"
		req.Header.Set("X-Forwarded-For", "203.0.113.10, 10.0.0.1")
		_ = a.VerifyRequest(req, nil)
	}

	// Client A must now be rate-limited.
	reqA := httptest.NewRequest(http.MethodPost, "/panel/api/verify", nil)
	reqA.RemoteAddr = "127.0.0.1:50002"
	reqA.Header.Set("X-Forwarded-For", "203.0.113.10, 10.0.0.1")
	if err := a.VerifyRequest(reqA, nil); err != ErrRateLimited {
		t.Fatalf("expected ErrRateLimited for client A, got %v", err)
	}

	// Client B behind the exact same reverse proxy IP must NOT be rate-limited.
	ts := strconv.FormatInt(now.UnixMilli(), 10)
	nonce := "client-b-unique-nonce-123456"
	sig := SignRequest([]byte("proxy-rate-secret"), http.MethodPost, "/panel/api/verify", ts, nonce, nil)
	reqB := httptest.NewRequest(http.MethodPost, "/panel/api/verify", nil)
	reqB.RemoteAddr = "127.0.0.1:50003"
	reqB.Header.Set("X-Forwarded-For", "198.51.100.22, 10.0.0.1")
	reqB.Header.Set(HeaderTimestamp, ts)
	reqB.Header.Set(HeaderNonce, nonce)
	reqB.Header.Set(HeaderSignature, sig)
	if err := a.VerifyRequest(reqB, nil); err != nil {
		t.Fatalf("expected client B behind same proxy to succeed, got %v", err)
	}
}
