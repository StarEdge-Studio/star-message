package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	HeaderTimestamp = "X-Admin-Ts"
	HeaderNonce     = "X-Admin-Nonce"
	HeaderSignature = "X-Admin-Sig"
	HeaderServerNow = "X-Server-Time"

	adminReqDomain = "starmessage-admin-req-v1"
	wsAuthDomain   = "starmessage-ws-v1"

	maxClockSkew       = 60 * time.Second
	nonceRetention     = 150 * time.Second
	maxTrackedNonces   = 16384
	maxAuthFailPerMin  = 12
	authFailWindow     = time.Minute
	minNonceEncodedLen = 16
	maxNonceEncodedLen = 128
)

var (
	ErrMissingHeaders = errors.New("missing authentication headers")
	ErrClockSkew      = errors.New("request timestamp outside allowed window")
	ErrNonceReplay    = errors.New("request nonce invalid or replayed")
	ErrInvalidSig     = errors.New("invalid signature")
	ErrRateLimited    = errors.New("too many failed authentication attempts")
)

// AdminAuth implements replay-resistant HMAC-SHA-512 per-request authentication
// so the admin secret never travels over the network in plaintext or as a replayable token.
type AdminAuth struct {
	secret         []byte
	ipHashKey      []byte
	clientIPHeader string
	mu             sync.Mutex
	seenNonces     map[string]time.Time
	failBuckets    map[string][]time.Time
	nowFn          func() time.Time
}

// SetClientIPHeader configures an optional trusted proxy header (e.g. "CF-Connecting-IP", "X-Real-IP",
// or "X-Forwarded-For") for per-client rate limiting behind a reverse proxy or CDN.
// Leave empty when exposed directly to the internet so clients cannot spoof their IP.
func (a *AdminAuth) SetClientIPHeader(header string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.clientIPHeader = strings.TrimSpace(header)
}

// NewAdminAuth initializes AdminAuth with the provided secret.
// If secret is empty, a cryptographically random 32-byte URL-safe secret is generated
// and returned alongside the AdminAuth instance.
func NewAdminAuth(secret string) (*AdminAuth, string, error) {
	generated := ""
	if strings.TrimSpace(secret) == "" {
		raw := make([]byte, 32)
		if _, err := rand.Read(raw); err != nil {
			return nil, "", fmt.Errorf("generate admin secret: %w", err)
		}
		generated = base64.RawURLEncoding.EncodeToString(raw)
		secret = generated
		clear(raw)
	}

	ipKey := make([]byte, 32)
	if _, err := rand.Read(ipKey); err != nil {
		return nil, "", fmt.Errorf("generate ephemeral ip hash key: %w", err)
	}

	return &AdminAuth{
		secret:      []byte(secret),
		ipHashKey:   ipKey,
		seenNonces:  make(map[string]time.Time),
		failBuckets: make(map[string][]time.Time),
		nowFn:       time.Now,
	}, generated, nil
}

// ResolveAdminPath normalizes an optional custom admin path segment or generates
// a cryptographically random 16-byte URL-safe path segment (e.g. "/k9X2...").
func ResolveAdminPath(configured string) (string, bool, error) {
	trimmed := strings.Trim(strings.TrimSpace(configured), "/")
	if trimmed != "" {
		if strings.ContainsAny(trimmed, "/\\?#@ \t\r\n") || trimmed == "api" || trimmed == "assets" || trimmed == "favicon.svg" {
			return "", false, fmt.Errorf("invalid admin path segment")
		}
		return "/" + trimmed, false, nil
	}
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return "", false, fmt.Errorf("generate admin path: %w", err)
	}
	seg := base64.RawURLEncoding.EncodeToString(raw)
	clear(raw)
	return "/" + seg, true, nil
}

// Zeroize overwrites in-memory key material on shutdown.
func (a *AdminAuth) Zeroize() {
	a.mu.Lock()
	defer a.mu.Unlock()
	clear(a.secret)
	clear(a.ipHashKey)
	clear(a.seenNonces)
	clear(a.failBuckets)
}

// SignRequest computes the canonical HMAC-SHA-512 signature for an admin request.
func SignRequest(secret []byte, method, path, tsMillis, nonce string, body []byte) string {
	bodySum := sha256.Sum256(body)
	payload := adminReqDomain + ":" +
		strings.ToUpper(method) + ":" +
		path + ":" +
		tsMillis + ":" +
		nonce + ":" +
		hex.EncodeToString(bodySum[:])

	mac := hmac.New(sha512.New, secret)
	mac.Write([]byte(payload))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

// ComputeWSProof computes the challenge-response HMAC-SHA-512 proof for WebSocket authentication.
func ComputeWSProof(wsSecret []byte, roomID, role, challengeNonce string) []byte {
	payload := wsAuthDomain + ":" + roomID + ":" + role + ":" + challengeNonce
	mac := hmac.New(sha512.New, wsSecret)
	mac.Write([]byte(payload))
	return mac.Sum(nil)
}

// VerifyWSProof verifies a base64url-encoded WebSocket challenge-response proof in constant time.
func VerifyWSProof(wsSecret []byte, roomID, role, challengeNonce, proofB64 string) bool {
	if len(wsSecret) == 0 || challengeNonce == "" || proofB64 == "" {
		return false
	}
	got, err := base64.RawURLEncoding.DecodeString(proofB64)
	if err != nil {
		return false
	}
	expected := ComputeWSProof(wsSecret, roomID, role, challengeNonce)
	defer clear(expected)
	defer clear(got)
	return hmac.Equal(got, expected)
}

// VerifyRequest validates timestamp, anti-replay nonce, per-hashed-IP failure rate limit,
// and constant-time HMAC-SHA-512 signature over method, path, timestamp, nonce, and body hash.
func (a *AdminAuth) VerifyRequest(r *http.Request, body []byte) error {
	now := a.nowFn()
	ipKey := a.hashClientIP(r)

	a.mu.Lock()
	if a.isRateLimitedLocked(ipKey, now) {
		a.mu.Unlock()
		return ErrRateLimited
	}
	a.mu.Unlock()

	tsStr := strings.TrimSpace(r.Header.Get(HeaderTimestamp))
	nonce := strings.TrimSpace(r.Header.Get(HeaderNonce))
	sigStr := strings.TrimSpace(r.Header.Get(HeaderSignature))

	if tsStr == "" || nonce == "" || sigStr == "" {
		a.recordFailure(ipKey, now)
		return ErrMissingHeaders
	}
	if len(nonce) < minNonceEncodedLen || len(nonce) > maxNonceEncodedLen {
		a.recordFailure(ipKey, now)
		return ErrNonceReplay
	}

	tsMillis, err := strconv.ParseInt(tsStr, 10, 64)
	if err != nil {
		a.recordFailure(ipKey, now)
		return ErrClockSkew
	}
	reqTime := time.UnixMilli(tsMillis)
	skew := now.Sub(reqTime)
	if skew < -maxClockSkew || skew > maxClockSkew {
		// Do not penalize legitimate clock skew as a brute-force failure.
		return ErrClockSkew
	}

	expectedSig := SignRequest(a.secret, r.Method, r.URL.Path, tsStr, nonce, body)
	gotRaw, err1 := base64.RawURLEncoding.DecodeString(sigStr)
	expRaw, err2 := base64.RawURLEncoding.DecodeString(expectedSig)
	if err1 != nil || err2 != nil || !hmac.Equal(gotRaw, expRaw) {
		clear(gotRaw)
		clear(expRaw)
		a.recordFailure(ipKey, now)
		return ErrInvalidSig
	}
	clear(gotRaw)
	clear(expRaw)

	// Record nonce only after signature verification succeeds so unauthenticated traffic cannot fill the nonce map.
	a.mu.Lock()
	defer a.mu.Unlock()
	a.pruneNoncesLocked(now)
	if _, exists := a.seenNonces[nonce]; exists {
		return ErrNonceReplay
	}
	if len(a.seenNonces) >= maxTrackedNonces {
		// Emergency evict oldest entries to maintain bounded memory.
		for k, exp := range a.seenNonces {
			if now.After(exp) {
				delete(a.seenNonces, k)
			}
		}
		if len(a.seenNonces) >= maxTrackedNonces {
			return ErrNonceReplay
		}
	}
	a.seenNonces[nonce] = now.Add(nonceRetention)
	return nil
}

// hashClientIP derives a non-reversible per-boot pseudonym for rate limiting without storing raw IPs in RAM.
func (a *AdminAuth) hashClientIP(r *http.Request) string {
	a.mu.Lock()
	hdrName := a.clientIPHeader
	a.mu.Unlock()

	host := ""
	if hdrName != "" {
		if raw := strings.TrimSpace(r.Header.Get(hdrName)); raw != "" {
			// Support comma-separated headers such as X-Forwarded-For (leftmost client IP).
			candidate := strings.TrimSpace(strings.Split(raw, ",")[0])
			if parsed, err := netip.ParseAddr(candidate); err == nil {
				host = parsed.Unmap().String()
			}
		}
	}
	if host == "" {
		var err error
		host, _, err = net.SplitHostPort(r.RemoteAddr)
		if err != nil {
			host = r.RemoteAddr
		}
	}
	mac := hmac.New(sha256.New, a.ipHashKey)
	mac.Write([]byte(host))
	return hex.EncodeToString(mac.Sum(nil)[:16])
}

func (a *AdminAuth) isRateLimitedLocked(ipKey string, now time.Time) bool {
	cutoff := now.Add(-authFailWindow)
	entries := a.failBuckets[ipKey]
	valid := entries[:0]
	for _, ts := range entries {
		if ts.After(cutoff) {
			valid = append(valid, ts)
		}
	}
	if len(valid) == 0 {
		delete(a.failBuckets, ipKey)
		return false
	}
	a.failBuckets[ipKey] = valid
	return len(valid) >= maxAuthFailPerMin
}

func (a *AdminAuth) recordFailure(ipKey string, now time.Time) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if len(a.failBuckets) > 4096 {
		cutoff := now.Add(-authFailWindow)
		for k, v := range a.failBuckets {
			if len(v) == 0 || v[len(v)-1].Before(cutoff) {
				delete(a.failBuckets, k)
			}
		}
	}
	a.failBuckets[ipKey] = append(a.failBuckets[ipKey], now)
}

func (a *AdminAuth) pruneNoncesLocked(now time.Time) {
	for k, exp := range a.seenNonces {
		if now.After(exp) {
			delete(a.seenNonces, k)
		}
	}
}
