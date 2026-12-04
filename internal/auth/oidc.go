package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

const (
	oidcTxCookieName   = "star_oidc_tx"
	oidcSessCookieName = "star_admin_sess"
	oidcTxTTL          = 5 * time.Minute
	maxPendingOIDCTx   = 256
	maxActiveOIDCSess  = 64
)

// OIDCOptions configures OIDC authentication with strict subject (sub) whitelisting.
type OIDCOptions struct {
	ProviderName      string
	IssuerURL         string
	ClientID          string
	ClientSecret      string
	RedirectURL       string
	Scopes            []string
	AllowedSubs       []string
	SessionTTLSeconds int
	HTTPClient        *http.Client // Optional custom HTTP client (primarily for testing).
}

type pendingOIDCTx struct {
	txID         string
	nonce        string
	codeVerifier string
	redirectURL  string
	expiresAt    time.Time
}

// OIDCSession represents an ephemeral in-memory authenticated admin session.
type OIDCSession struct {
	ID          string
	Subject     string
	DisplayName string
	CSRFKey     []byte // Raw UTF-8 base64url string bytes used to sign HMAC-SHA-512 API requests.
	ExpiresAt   time.Time
}

// OIDCAuth handles Authorization Code + PKCE (S256) + Nonce + sub-whitelist verification
// and manages pure-RAM admin sessions bound to HttpOnly SameSite=Strict cookies + per-request HMAC.
type OIDCAuth struct {
	providerName string
	redirectURL  string
	allowedSubs  []string
	sessionTTL   time.Duration
	oauth2Cfg    oauth2.Config
	verifier     *oidc.IDTokenVerifier
	httpClient   *http.Client

	mu         sync.Mutex
	pending    map[string]*pendingOIDCTx
	sessions   map[string]*OIDCSession
	seenNonces map[string]time.Time
	nowFn      func() time.Time
}

// NewOIDCAuth performs OIDC discovery against the issuer and initializes the ID token verifier.
func NewOIDCAuth(ctx context.Context, opts OIDCOptions) (*OIDCAuth, error) {
	if len(opts.AllowedSubs) == 0 {
		return nil, errors.New("oidc allowed_subs must not be empty")
	}
	if opts.HTTPClient != nil {
		ctx = oidc.ClientContext(ctx, opts.HTTPClient)
	}
	provider, err := oidc.NewProvider(ctx, opts.IssuerURL)
	if err != nil {
		return nil, fmt.Errorf("oidc discovery (%s): %w", opts.IssuerURL, err)
	}

	scopes := opts.Scopes
	if len(scopes) == 0 {
		scopes = []string{oidc.ScopeOpenID, "profile", "email"}
	}
	ttl := time.Duration(opts.SessionTTLSeconds) * time.Second
	if ttl < 5*time.Minute {
		ttl = 8 * time.Hour
	}

	providerName := strings.TrimSpace(opts.ProviderName)
	if providerName == "" {
		providerName = "OIDC"
	}

	allowedCopy := make([]string, len(opts.AllowedSubs))
	copy(allowedCopy, opts.AllowedSubs)

	return &OIDCAuth{
		providerName: providerName,
		redirectURL:  strings.TrimSpace(opts.RedirectURL),
		allowedSubs:  allowedCopy,
		sessionTTL:   ttl,
		oauth2Cfg: oauth2.Config{
			ClientID:     opts.ClientID,
			ClientSecret: opts.ClientSecret,
			Endpoint:     provider.Endpoint(),
			Scopes:       scopes,
		},
		verifier:   provider.Verifier(&oidc.Config{ClientID: opts.ClientID}),
		httpClient: opts.HTTPClient,
		pending:    make(map[string]*pendingOIDCTx),
		sessions:   make(map[string]*OIDCSession),
		seenNonces: make(map[string]time.Time),
		nowFn:      time.Now,
	}, nil
}

func (o *OIDCAuth) ProviderName() string {
	return o.providerName
}

// Zeroize overwrites all active sessions and pending login material in RAM on shutdown.
func (o *OIDCAuth) Zeroize() {
	o.mu.Lock()
	defer o.mu.Unlock()
	for k, s := range o.sessions {
		clear(s.CSRFKey)
		delete(o.sessions, k)
	}
	clear(o.pending)
	clear(o.seenNonces)
}

// HandleLogin starts an OIDC Authorization Code + PKCE (S256) flow bound to a short-lived HttpOnly tx cookie.
func (o *OIDCAuth) HandleLogin(w http.ResponseWriter, r *http.Request, adminPath string) {
	state, err := randomB64URL(32)
	if err != nil {
		http.Error(w, "entropy error", http.StatusInternalServerError)
		return
	}
	nonce, err := randomB64URL(32)
	if err != nil {
		http.Error(w, "entropy error", http.StatusInternalServerError)
		return
	}
	txID, err := randomB64URL(32)
	if err != nil {
		http.Error(w, "entropy error", http.StatusInternalServerError)
		return
	}
	codeVerifier := oauth2.GenerateVerifier()
	redirectURL := o.resolveRedirectURL(r, adminPath)

	now := o.nowFn()
	o.mu.Lock()
	o.prunePendingLocked(now)
	if len(o.pending) >= maxPendingOIDCTx {
		o.mu.Unlock()
		http.Error(w, "too many pending logins", http.StatusTooManyRequests)
		return
	}
	o.pending[state] = &pendingOIDCTx{
		txID:         txID,
		nonce:        nonce,
		codeVerifier: codeVerifier,
		redirectURL:  redirectURL,
		expiresAt:    now.Add(oidcTxTTL),
	}
	o.mu.Unlock()

	http.SetCookie(w, &http.Cookie{
		Name:     oidcTxCookieName,
		Value:    txID,
		Path:     adminPath,
		HttpOnly: true,
		Secure:   isRequestHTTPS(r),
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(oidcTxTTL.Seconds()),
	})

	cfg := o.oauth2Cfg
	cfg.RedirectURL = redirectURL
	authURL := cfg.AuthCodeURL(
		state,
		oidc.Nonce(nonce),
		oauth2.S256ChallengeOption(codeVerifier),
	)
	http.Redirect(w, r, authURL, http.StatusFound)
}

// HandleCallback validates state, tx cookie, PKCE code exchange, ID Token signature/nonce,
// and strict allowed_subs membership before minting an ephemeral in-RAM admin session.
func (o *OIDCAuth) HandleCallback(w http.ResponseWriter, r *http.Request, adminPath string) {
	// Always clear the single-use login transaction cookie immediately.
	http.SetCookie(w, &http.Cookie{
		Name:     oidcTxCookieName,
		Value:    "",
		Path:     adminPath,
		HttpOnly: true,
		Secure:   isRequestHTTPS(r),
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
	})

	if r.URL.Query().Get("error") != "" {
		http.Redirect(w, r, adminPath+"?auth_err=idp_denied", http.StatusFound)
		return
	}

	state := r.URL.Query().Get("state")
	code := r.URL.Query().Get("code")
	if state == "" || code == "" {
		http.Redirect(w, r, adminPath+"?auth_err=invalid_callback", http.StatusFound)
		return
	}

	txCookie, err := r.Cookie(oidcTxCookieName)
	if err != nil || txCookie.Value == "" {
		http.Redirect(w, r, adminPath+"?auth_err=state_mismatch", http.StatusFound)
		return
	}

	now := o.nowFn()
	o.mu.Lock()
	tx, ok := o.pending[state]
	if ok {
		delete(o.pending, state) // Atomic single-use state consumption.
	}
	o.mu.Unlock()

	if !ok || now.After(tx.expiresAt) || subtle.ConstantTimeCompare([]byte(txCookie.Value), []byte(tx.txID)) != 1 {
		http.Redirect(w, r, adminPath+"?auth_err=state_mismatch", http.StatusFound)
		return
	}

	ctx := r.Context()
	if o.httpClient != nil {
		ctx = oidc.ClientContext(ctx, o.httpClient)
	}
	cfg := o.oauth2Cfg
	cfg.RedirectURL = tx.redirectURL
	oauth2Token, err := cfg.Exchange(ctx, code, oauth2.VerifierOption(tx.codeVerifier))
	if err != nil {
		http.Redirect(w, r, adminPath+"?auth_err=exchange_failed", http.StatusFound)
		return
	}

	rawIDToken, ok := oauth2Token.Extra("id_token").(string)
	if !ok || rawIDToken == "" {
		http.Redirect(w, r, adminPath+"?auth_err=missing_id_token", http.StatusFound)
		return
	}

	idToken, err := o.verifier.Verify(ctx, rawIDToken)
	if err != nil {
		http.Redirect(w, r, adminPath+"?auth_err=token_invalid", http.StatusFound)
		return
	}

	if subtle.ConstantTimeCompare([]byte(idToken.Nonce), []byte(tx.nonce)) != 1 {
		http.Redirect(w, r, adminPath+"?auth_err=nonce_mismatch", http.StatusFound)
		return
	}

	if !o.isSubAllowed(idToken.Subject) {
		http.Redirect(w, r, adminPath+"?auth_err=forbidden", http.StatusFound)
		return
	}

	var claims struct {
		Name              string `json:"name"`
		PreferredUsername string `json:"preferred_username"`
		Email             string `json:"email"`
	}
	_ = idToken.Claims(&claims)

	displayName := firstNonEmpty(claims.Name, claims.PreferredUsername, claims.Email, idToken.Subject)

	sessID, err := randomB64URL(32)
	if err != nil {
		http.Error(w, "entropy error", http.StatusInternalServerError)
		return
	}
	csrfKeyStr, err := randomB64URL(32)
	if err != nil {
		http.Error(w, "entropy error", http.StatusInternalServerError)
		return
	}

	expiresAt := now.Add(o.sessionTTL)
	sess := &OIDCSession{
		ID:          sessID,
		Subject:     idToken.Subject,
		DisplayName: displayName,
		CSRFKey:     []byte(csrfKeyStr),
		ExpiresAt:   expiresAt,
	}

	o.mu.Lock()
	o.pruneSessionsLocked(now)
	if len(o.sessions) >= maxActiveOIDCSess {
		// Evict oldest session to keep bounded memory.
		var oldestKey string
		var oldestExp time.Time
		for k, s := range o.sessions {
			if oldestKey == "" || s.ExpiresAt.Before(oldestExp) {
				oldestKey = k
				oldestExp = s.ExpiresAt
			}
		}
		if oldestKey != "" {
			clear(o.sessions[oldestKey].CSRFKey)
			delete(o.sessions, oldestKey)
		}
	}
	o.sessions[sessID] = sess
	o.mu.Unlock()

	http.SetCookie(w, &http.Cookie{
		Name:     oidcSessCookieName,
		Value:    sessID,
		Path:     adminPath,
		HttpOnly: true,
		Secure:   isRequestHTTPS(r),
		SameSite: http.SameSiteStrictMode,
		MaxAge:   int(o.sessionTTL.Seconds()),
	})
	http.Redirect(w, r, adminPath, http.StatusFound)
}

// GetSession returns the currently authenticated OIDC session from the HttpOnly cookie, if valid.
func (o *OIDCAuth) GetSession(r *http.Request) (*OIDCSession, bool) {
	c, err := r.Cookie(oidcSessCookieName)
	if err != nil || c.Value == "" {
		return nil, false
	}

	now := o.nowFn()
	o.mu.Lock()
	defer o.mu.Unlock()
	sess, ok := o.sessions[c.Value]
	if !ok {
		return nil, false
	}
	if now.After(sess.ExpiresAt) {
		clear(sess.CSRFKey)
		delete(o.sessions, c.Value)
		return nil, false
	}
	// Return a safe copy of CSRFKey bytes so callers never race with Zeroize.
	keyCopy := make([]byte, len(sess.CSRFKey))
	copy(keyCopy, sess.CSRFKey)
	return &OIDCSession{
		ID:          sess.ID,
		Subject:     sess.Subject,
		DisplayName: sess.DisplayName,
		CSRFKey:     keyCopy,
		ExpiresAt:   sess.ExpiresAt,
	}, true
}

// RevokeSession deletes and zeroizes the current OIDC session and clears the HttpOnly cookie.
func (o *OIDCAuth) RevokeSession(w http.ResponseWriter, r *http.Request, adminPath string) {
	if c, err := r.Cookie(oidcSessCookieName); err == nil && c.Value != "" {
		o.mu.Lock()
		if sess, ok := o.sessions[c.Value]; ok {
			clear(sess.CSRFKey)
			delete(o.sessions, c.Value)
		}
		o.mu.Unlock()
	}

	http.SetCookie(w, &http.Cookie{
		Name:     oidcSessCookieName,
		Value:    "",
		Path:     adminPath,
		HttpOnly: true,
		Secure:   isRequestHTTPS(r),
		SameSite: http.SameSiteStrictMode,
		MaxAge:   -1,
	})
}

// VerifyRequest validates BOTH the HttpOnly OIDC session cookie AND a fresh non-replayable
// per-request HMAC-SHA-512 signature computed with that session's CSRFKey.
func (o *OIDCAuth) VerifyRequest(r *http.Request, body []byte) error {
	sess, ok := o.GetSession(r)
	if !ok {
		return ErrInvalidSig
	}
	defer clear(sess.CSRFKey)

	now := o.nowFn()
	tsStr := strings.TrimSpace(r.Header.Get(HeaderTimestamp))
	nonce := strings.TrimSpace(r.Header.Get(HeaderNonce))
	sigStr := strings.TrimSpace(r.Header.Get(HeaderSignature))

	if tsStr == "" || nonce == "" || sigStr == "" {
		return ErrMissingHeaders
	}
	if len(nonce) < minNonceEncodedLen || len(nonce) > maxNonceEncodedLen {
		return ErrNonceReplay
	}

	tsMillis, err := strconv.ParseInt(tsStr, 10, 64)
	if err != nil {
		return ErrClockSkew
	}
	skew := now.Sub(time.UnixMilli(tsMillis))
	if skew < -maxClockSkew || skew > maxClockSkew {
		return ErrClockSkew
	}

	expectedSig := SignRequest(sess.CSRFKey, r.Method, r.URL.Path, tsStr, nonce, body)
	gotRaw, err1 := base64.RawURLEncoding.DecodeString(sigStr)
	expRaw, err2 := base64.RawURLEncoding.DecodeString(expectedSig)
	defer clear(gotRaw)
	defer clear(expRaw)
	if err1 != nil || err2 != nil || !hmac.Equal(gotRaw, expRaw) {
		return ErrInvalidSig
	}

	o.mu.Lock()
	defer o.mu.Unlock()
	for k, exp := range o.seenNonces {
		if now.After(exp) {
			delete(o.seenNonces, k)
		}
	}
	if _, exists := o.seenNonces[nonce]; exists {
		return ErrNonceReplay
	}
	if len(o.seenNonces) >= maxTrackedNonces {
		return ErrNonceReplay
	}
	o.seenNonces[nonce] = now.Add(nonceRetention)
	return nil
}

func (o *OIDCAuth) isSubAllowed(sub string) bool {
	if sub == "" {
		return false
	}
	matched := 0
	for _, allowed := range o.allowedSubs {
		if subtle.ConstantTimeCompare([]byte(sub), []byte(allowed)) == 1 {
			matched = 1
		}
	}
	return matched == 1
}

func (o *OIDCAuth) resolveRedirectURL(r *http.Request, adminPath string) string {
	if o.redirectURL != "" {
		return o.redirectURL
	}
	scheme := "http"
	if isRequestHTTPS(r) {
		scheme = "https"
	}
	return scheme + "://" + r.Host + adminPath + "/oidc/callback"
}

func (o *OIDCAuth) prunePendingLocked(now time.Time) {
	for k, tx := range o.pending {
		if now.After(tx.expiresAt) {
			delete(o.pending, k)
		}
	}
}

func (o *OIDCAuth) pruneSessionsLocked(now time.Time) {
	for k, s := range o.sessions {
		if now.After(s.ExpiresAt) {
			clear(s.CSRFKey)
			delete(o.sessions, k)
		}
	}
}

func isRequestHTTPS(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	xfp := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto"))
	if xfp == "" {
		return false
	}
	first := strings.TrimSpace(strings.Split(xfp, ",")[0])
	return strings.EqualFold(first, "https")
}

func randomB64URL(n int) (string, error) {
	buf := make([]byte, n)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	out := base64.RawURLEncoding.EncodeToString(buf)
	clear(buf)
	return out, nil
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
