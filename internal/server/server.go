package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"html"
	"io"
	"io/fs"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"

	"star-message/internal/auth"
	"star-message/internal/relay"
)

const (
	maxJSONBodyBytes = 64 * 1024
)

// Server wires HTTP API, WebSocket relay, hidden admin console path, optional OIDC auth,
// strict security headers, and embedded SPA assets.
type Server struct {
	auth      *auth.AdminAuth
	oidcAuth  *auth.OIDCAuth
	manager   *relay.Manager
	static    fs.FS
	adminPath string // Always starts with "/" and has no trailing slash, e.g. "/xK9m..."
	mux       *http.ServeMux
}

func New(adminAuth *auth.AdminAuth, oidcAuth *auth.OIDCAuth, manager *relay.Manager, staticFS fs.FS, adminPath string) *Server {
	cleanedAdmin := "/" + strings.Trim(strings.TrimSpace(adminPath), "/")
	if cleanedAdmin == "/" {
		cleanedAdmin = "/console"
	}
	s := &Server{
		auth:      adminAuth,
		oidcAuth:  oidcAuth,
		manager:   manager,
		static:    staticFS,
		adminPath: cleanedAdmin,
		mux:       http.NewServeMux(),
	}
	s.registerRoutes()
	return s
}

func (s *Server) AdminPath() string {
	return s.adminPath
}

func (s *Server) Handler() http.Handler {
	return s.securityMiddleware(s.mux)
}

func (s *Server) registerRoutes() {
	// Public minimal endpoints
	s.mux.HandleFunc("GET /api/time", s.handleTime)
	s.mux.HandleFunc("POST /api/rooms/claim", s.handleClaimInvite)
	s.mux.HandleFunc("GET /api/ws", s.handleWS)

	// Hidden admin auth & session endpoints mounted strictly under the secret startup path
	s.mux.HandleFunc("GET "+s.adminPath+"/api/session", s.handleAdminSession)
	s.mux.HandleFunc("POST "+s.adminPath+"/api/logout", s.handleAdminLogout)
	if s.oidcAuth != nil {
		s.mux.HandleFunc("GET "+s.adminPath+"/oidc/login", s.handleOIDCLogin)
		s.mux.HandleFunc("GET "+s.adminPath+"/oidc/callback", s.handleOIDCCallback)
	} else {
		// Secret login verify endpoint is disabled completely when OIDC mode is active.
		s.mux.HandleFunc("POST "+s.adminPath+"/api/verify", s.withAdminAuth(s.handleAdminVerify))
	}

	// Protected admin room management endpoints
	s.mux.HandleFunc("POST "+s.adminPath+"/api/rooms", s.withAdminAuth(s.handleCreateRoom))
	s.mux.HandleFunc("GET "+s.adminPath+"/api/rooms", s.withAdminAuth(s.handleListRooms))
	s.mux.HandleFunc("DELETE "+s.adminPath+"/api/rooms/{id}", s.withAdminAuth(s.handleDestroyRoom))

	// Hidden admin SPA entry (strict exact path match)
	s.mux.HandleFunc("GET "+s.adminPath, s.handleAdminEntry)
	s.mux.HandleFunc("GET "+s.adminPath+"/{$}", s.handleAdminEntry)

	// Public root & static assets (unknown paths return strict 404)
	s.mux.HandleFunc("/", s.handlePublicStatic)
}

// securityMiddleware applies hardened headers to every response and avoids any access/PII logging.
func (s *Server) securityMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set(auth.HeaderServerNow, strconv.FormatInt(time.Now().UnixMilli(), 10))
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		h.Set("Cache-Control", "private, no-store, no-cache, must-revalidate, max-age=0")
		h.Set("CDN-Cache-Control", "no-store")
		h.Set("Cloudflare-CDN-Cache-Control", "no-store")
		h.Set("Pragma", "no-cache")
		h.Set("Content-Security-Policy",
			"default-src 'self'; "+
				"script-src 'self'; "+
				"style-src 'self' 'unsafe-inline'; "+
				"img-src 'self' blob: data:; "+
				"font-src 'self' data:; "+
				"connect-src 'self' ws: wss:; "+
				"media-src 'self' blob:; "+
				"object-src 'none'; "+
				"base-uri 'none'; "+
				"frame-ancestors 'none'; "+
				"form-action 'self'")
		next.ServeHTTP(w, r)
	})
}

type authedHandler func(w http.ResponseWriter, r *http.Request, body []byte)

func (s *Server) withAdminAuth(next authedHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		body, err := readBoundedBody(r)
		if err != nil {
			writeJSONError(w, http.StatusRequestEntityTooLarge, "request body too large")
			return
		}
		defer clear(body)

		var verifyErr error
		if s.oidcAuth != nil {
			verifyErr = s.oidcAuth.VerifyRequest(r, body)
		} else {
			verifyErr = s.auth.VerifyRequest(r, body)
		}

		if verifyErr != nil {
			status := http.StatusUnauthorized
			code := "unauthorized"
			switch {
			case errors.Is(verifyErr, auth.ErrRateLimited):
				status = http.StatusTooManyRequests
				code = "rate_limited"
			case errors.Is(verifyErr, auth.ErrClockSkew):
				status = http.StatusUnauthorized
				code = "clock_skew"
			case errors.Is(verifyErr, auth.ErrNonceReplay):
				status = http.StatusUnauthorized
				code = "nonce_replay"
			}
			writeJSONError(w, status, code)
			return
		}
		next(w, r, body)
	}
}

func (s *Server) handleTime(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]int64{
		"serverNowMs": time.Now().UnixMilli(),
	})
}

func (s *Server) handleOIDCLogin(w http.ResponseWriter, r *http.Request) {
	s.oidcAuth.HandleLogin(w, r, s.adminPath)
}

func (s *Server) handleOIDCCallback(w http.ResponseWriter, r *http.Request) {
	s.oidcAuth.HandleCallback(w, r, s.adminPath)
}

func (s *Server) handleAdminSession(w http.ResponseWriter, r *http.Request) {
	if s.oidcAuth == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"authMode":      "secret",
			"authenticated": false,
			"serverNowMs":   time.Now().UnixMilli(),
		})
		return
	}

	sess, ok := s.oidcAuth.GetSession(r)
	if !ok {
		writeJSON(w, http.StatusOK, map[string]any{
			"authMode":      "oidc",
			"providerName":  s.oidcAuth.ProviderName(),
			"authenticated": false,
			"serverNowMs":   time.Now().UnixMilli(),
		})
		return
	}
	defer clear(sess.CSRFKey)

	writeJSON(w, http.StatusOK, map[string]any{
		"authMode":      "oidc",
		"providerName":  s.oidcAuth.ProviderName(),
		"authenticated": true,
		"subject":       sess.Subject,
		"displayName":   sess.DisplayName,
		"csrfKey":       string(sess.CSRFKey),
		"expiresAtMs":   sess.ExpiresAt.UnixMilli(),
		"serverNowMs":   time.Now().UnixMilli(),
	})
}

func (s *Server) handleAdminLogout(w http.ResponseWriter, r *http.Request) {
	if s.oidcAuth == nil {
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		return
	}
	body, err := readBoundedBody(r)
	if err != nil {
		writeJSONError(w, http.StatusRequestEntityTooLarge, "request body too large")
		return
	}
	defer clear(body)

	// Require valid HMAC signature if an active session exists to block cross-site logout CSRF.
	if _, active := s.oidcAuth.GetSession(r); active {
		if err := s.oidcAuth.VerifyRequest(r, body); err != nil {
			writeJSONError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
	}
	s.oidcAuth.RevokeSession(w, r, s.adminPath)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleAdminVerify(w http.ResponseWriter, _ *http.Request, _ []byte) {
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"serverNowMs": time.Now().UnixMilli(),
	})
}

func (s *Server) handleCreateRoom(w http.ResponseWriter, _ *http.Request, body []byte) {
	var req relay.CreateRoomRequest
	if err := json.Unmarshal(body, &req); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid json payload")
		return
	}
	resp, err := s.manager.CreateRoom(req)
	if err != nil {
		switch {
		case errors.Is(err, relay.ErrRoomLimitReached):
			writeJSONError(w, http.StatusTooManyRequests, err.Error())
		case errors.Is(err, relay.ErrInvalidConfig), errors.Is(err, relay.ErrInvalidPublicKey):
			writeJSONError(w, http.StatusBadRequest, err.Error())
		default:
			writeJSONError(w, http.StatusInternalServerError, "failed to create room")
		}
		return
	}
	writeJSON(w, http.StatusCreated, resp)
}

func (s *Server) handleListRooms(w http.ResponseWriter, _ *http.Request, _ []byte) {
	rooms := s.manager.ListRooms()
	writeJSON(w, http.StatusOK, map[string]any{
		"rooms":       rooms,
		"serverNowMs": time.Now().UnixMilli(),
	})
}

func (s *Server) handleDestroyRoom(w http.ResponseWriter, r *http.Request, _ []byte) {
	id := r.PathValue("id")
	if id == "" {
		writeJSONError(w, http.StatusBadRequest, "missing room id")
		return
	}
	destroyed := s.manager.DestroyRoom(id, "admin_revoked")
	writeJSON(w, http.StatusOK, map[string]bool{
		"destroyed": destroyed,
	})
}

func (s *Server) handleClaimInvite(w http.ResponseWriter, r *http.Request) {
	body, err := readBoundedBody(r)
	if err != nil {
		writeJSONError(w, http.StatusRequestEntityTooLarge, "request body too large")
		return
	}
	defer clear(body)

	var req relay.ClaimInviteRequest
	if err := json.Unmarshal(body, &req); err != nil {
		writeJSONError(w, http.StatusNotFound, relay.ErrInviteNotFound.Error())
		return
	}
	resp, err := s.manager.ClaimInvite(req.InviteToken)
	if err != nil {
		// Uniform 404 prevents distinguishing nonexistent vs burned vs expired tokens.
		writeJSONError(w, http.StatusNotFound, relay.ErrInviteNotFound.Error())
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	s.manager.ServeWS(w, r)
}

// handleAdminEntry serves index.html tagged with <meta name="star-console" content="1">
// and active auth mode ONLY on the secret admin path.
func (s *Server) handleAdminEntry(w http.ResponseWriter, r *http.Request) {
	if s.static == nil {
		http.Error(w, "frontend assets not embedded", http.StatusServiceUnavailable)
		return
	}
	indexBytes, err := fs.ReadFile(s.static, "index.html")
	if err != nil {
		http.Error(w, "frontend not built", http.StatusServiceUnavailable)
		return
	}

	var metaTags strings.Builder
	metaTags.WriteString(`  <meta name="star-console" content="1" />` + "\n")
	if s.oidcAuth != nil {
		metaTags.WriteString(`  <meta name="star-auth-mode" content="oidc" />` + "\n")
		metaTags.WriteString(`  <meta name="star-oidc-provider" content="` + html.EscapeString(s.oidcAuth.ProviderName()) + `" />` + "\n")
	} else {
		metaTags.WriteString(`  <meta name="star-auth-mode" content="secret" />` + "\n")
	}
	metaTags.WriteString("  </head>")

	injected := bytes.Replace(indexBytes, []byte("</head>"), []byte(metaTags.String()), 1)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(injected)
}

// handlePublicStatic serves "/" (for #/j/... invite links) and embedded static assets;
// all other paths (including /admin, /login, /api/admin/*) strictly return 404.
func (s *Server) handlePublicStatic(w http.ResponseWriter, r *http.Request) {
	if s.static == nil {
		http.NotFound(w, r)
		return
	}

	cleaned := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")

	if cleaned == "" || cleaned == "." || cleaned == "index.html" {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		indexBytes, err := fs.ReadFile(s.static, "index.html")
		if err != nil {
			http.Error(w, "frontend not built", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(indexBytes)
		return
	}

	if strings.HasPrefix(cleaned, "assets/") || strings.HasPrefix(cleaned, "qface/") || cleaned == "favicon.svg" {
		if f, err := s.static.Open(cleaned); err == nil {
			stat, statErr := f.Stat()
			_ = f.Close()
			if statErr == nil && !stat.IsDir() {
				// Clear strict dynamic no-cache headers so reverse proxies and CDNs can cache static assets.
				w.Header().Del("Pragma")
				w.Header().Del("Cloudflare-CDN-Cache-Control")
				if strings.HasPrefix(cleaned, "assets/") || strings.HasPrefix(cleaned, "qface/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
					w.Header().Set("CDN-Cache-Control", "public, max-age=31536000, immutable")
				} else {
					w.Header().Set("Cache-Control", "public, max-age=86400")
					w.Header().Set("CDN-Cache-Control", "public, max-age=86400")
				}
				http.FileServer(http.FS(s.static)).ServeHTTP(w, r)
				return
			}
		}
	}

	http.NotFound(w, r)
}

func readBoundedBody(r *http.Request) ([]byte, error) {
	if r.Body == nil {
		return nil, nil
	}
	lr := io.LimitReader(r.Body, maxJSONBodyBytes+1)
	data, err := io.ReadAll(lr)
	if err != nil {
		return nil, err
	}
	if len(data) > maxJSONBodyBytes {
		clear(data)
		return nil, errors.New("body exceeds limit")
	}
	return data, nil
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	raw, err := json.Marshal(v)
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	defer clear(raw)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(raw)
}

func writeJSONError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
