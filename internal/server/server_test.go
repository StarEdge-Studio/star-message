package server

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"star-message/internal/auth"
	"star-message/internal/relay"

	"github.com/coder/websocket"
	"github.com/go-jose/go-jose/v4"
)

const testAdminPath = "/secret-panel-9a8b7c"

func signedAdminRequest(t *testing.T, ts *httptest.Server, secret, method, path string, body []byte) *http.Response {
	t.Helper()
	tsMillis := strconv.FormatInt(time.Now().UnixMilli(), 10)
	nonce := "test-nonce-" + strconv.FormatInt(time.Now().UnixNano(), 10)
	sig := auth.SignRequest([]byte(secret), method, path, tsMillis, nonce, body)

	req, err := http.NewRequest(method, ts.URL+path, bytes.NewReader(body))
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(auth.HeaderTimestamp, tsMillis)
	req.Header.Set(auth.HeaderNonce, nonce)
	req.Header.Set(auth.HeaderSignature, sig)

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("Do: %v", err)
	}
	return resp
}

func dialAndAuthWS(t *testing.T, ctx context.Context, baseURL, roomID, role, wsSecretB64 string) *websocket.Conn {
	t.Helper()
	wsURL := "ws" + strings.TrimPrefix(baseURL, "http") + "/api/ws"
	conn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("Dial %s: %v", role, err)
	}

	_, rawChallenge, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("Read challenge (%s): %v", role, err)
	}
	var ch relay.WSEnvelope
	if err := json.Unmarshal(rawChallenge, &ch); err != nil || ch.Type != "challenge" {
		t.Fatalf("expected challenge frame, got %s", string(rawChallenge))
	}

	secretRaw, err := base64.RawURLEncoding.DecodeString(wsSecretB64)
	if err != nil {
		t.Fatalf("decode ws secret: %v", err)
	}
	proof := auth.ComputeWSProof(secretRaw, roomID, role, ch.Nonce)
	authFrame, _ := json.Marshal(relay.WSEnvelope{
		Type:   "auth",
		RoomID: roomID,
		Role:   role,
		Proof:  base64.RawURLEncoding.EncodeToString(proof),
	})
	if err := conn.Write(ctx, websocket.MessageText, authFrame); err != nil {
		t.Fatalf("Write auth (%s): %v", role, err)
	}

	_, rawOK, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("Read auth_ok (%s): %v", role, err)
	}
	var okEnv relay.WSEnvelope
	if err := json.Unmarshal(rawOK, &okEnv); err != nil || okEnv.Type != "auth_ok" {
		t.Fatalf("expected auth_ok (%s), got %s", role, string(rawOK))
	}
	return conn
}

func readUntilType(t *testing.T, ctx context.Context, conn *websocket.Conn, wantType string) relay.WSEnvelope {
	t.Helper()
	for {
		_, raw, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("Read waiting for %s: %v", wantType, err)
		}
		var env relay.WSEnvelope
		if err := json.Unmarshal(raw, &env); err != nil {
			t.Fatalf("Unmarshal: %v", err)
		}
		if env.Type == wantType {
			return env
		}
	}
}

func TestHiddenAdminPathIsolation(t *testing.T) {
	a, _, err := auth.NewAdminAuth("hidden-path-secret")
	if err != nil {
		t.Fatalf("NewAdminAuth: %v", err)
	}
	defer a.Zeroize()

	mgr := relay.NewManager()
	defer mgr.DestroyAll("cleanup")

	fakeStatic := fstest.MapFS{
		"index.html":          {Data: []byte(`<!doctype html><html><head><title>Star</title></head><body></body></html>`)},
		"favicon.svg":         {Data: []byte(`<svg></svg>`)},
		"assets/app-abc12.js": {Data: []byte(`console.log("ok")`)},
		"qface/277.png":       {Data: []byte{0x89, 0x50, 0x4e, 0x47}},
	}
	ts := httptest.NewServer(New(a, nil, mgr, fakeStatic, testAdminPath).Handler())
	defer ts.Close()

	// 1. Root "/" returns public HTML WITHOUT star-console meta.
	rootResp, err := http.Get(ts.URL + "/")
	if err != nil {
		t.Fatalf("GET /: %v", err)
	}
	rootHTML, _ := io.ReadAll(rootResp.Body)
	rootResp.Body.Close()
	if rootResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on /, got %d", rootResp.StatusCode)
	}
	if strings.Contains(string(rootHTML), "star-console") {
		t.Fatal("root page must NOT expose star-console meta")
	}

	// 2. Probing /admin, /login, /api/admin/rooms must return 404.
	for _, probe := range []string{"/admin", "/login", "/console", "/api/admin/rooms", "/api/admin/verify"} {
		r, err := http.Get(ts.URL + probe)
		if err != nil {
			t.Fatalf("GET %s: %v", probe, err)
		}
		r.Body.Close()
		if r.StatusCode != http.StatusNotFound {
			t.Fatalf("expected 404 for %s, got %d", probe, r.StatusCode)
		}
	}

	// 3. Exact hidden admin path returns HTML WITH star-console meta.
	admResp, err := http.Get(ts.URL + testAdminPath)
	if err != nil {
		t.Fatalf("GET admin path: %v", err)
	}
	admHTML, _ := io.ReadAll(admResp.Body)
	admResp.Body.Close()
	if admResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on hidden admin path, got %d", admResp.StatusCode)
	}
	if !strings.Contains(string(admHTML), `name="star-console" content="1"`) {
		t.Fatal("hidden admin path must inject star-console meta")
	}

	// 4. Favicon and hashed assets emit CDN-cacheable headers without Pragma: no-cache,
	// while HTML/admin responses strictly emit CDN-Cache-Control: no-store.
	if rootResp.Header.Get("CDN-Cache-Control") != "no-store" ||
		rootResp.Header.Get("Cloudflare-CDN-Cache-Control") != "no-store" {
		t.Fatalf("root HTML must block CDN caching, got CDN-Cache-Control=%q", rootResp.Header.Get("CDN-Cache-Control"))
	}
	if admResp.Header.Get("CDN-Cache-Control") != "no-store" {
		t.Fatalf("admin entry must block CDN caching")
	}

	favResp, err := http.Get(ts.URL + "/favicon.svg")
	if err != nil {
		t.Fatalf("GET /favicon.svg: %v", err)
	}
	favResp.Body.Close()
	if favResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on /favicon.svg, got %d", favResp.StatusCode)
	}
	if favResp.Header.Get("Pragma") != "" || !strings.Contains(favResp.Header.Get("Cache-Control"), "public") {
		t.Fatalf("unexpected favicon cache headers: CC=%q Pragma=%q", favResp.Header.Get("Cache-Control"), favResp.Header.Get("Pragma"))
	}

	assetResp, err := http.Get(ts.URL + "/assets/app-abc12.js")
	if err != nil {
		t.Fatalf("GET /assets/app-abc12.js: %v", err)
	}
	assetResp.Body.Close()
	if assetResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on asset, got %d", assetResp.StatusCode)
	}
	if assetResp.Header.Get("Pragma") != "" ||
		assetResp.Header.Get("Cache-Control") != "public, max-age=31536000, immutable" ||
		assetResp.Header.Get("CDN-Cache-Control") != "public, max-age=31536000, immutable" {
		t.Fatalf("unexpected asset cache headers: CC=%q CDN=%q Pragma=%q",
			assetResp.Header.Get("Cache-Control"), assetResp.Header.Get("CDN-Cache-Control"), assetResp.Header.Get("Pragma"))
	}

	qfaceResp, err := http.Get(ts.URL + "/qface/277.png")
	if err != nil {
		t.Fatalf("GET /qface/277.png: %v", err)
	}
	qfaceResp.Body.Close()
	if qfaceResp.StatusCode != http.StatusOK ||
		qfaceResp.Header.Get("Pragma") != "" ||
		qfaceResp.Header.Get("CDN-Cache-Control") != "public, max-age=31536000, immutable" {
		t.Fatalf("unexpected qface response: status=%d CDN=%q Pragma=%q",
			qfaceResp.StatusCode, qfaceResp.Header.Get("CDN-Cache-Control"), qfaceResp.Header.Get("Pragma"))
	}
}

func TestEndToEndRelayAndExitDestroy(t *testing.T) {
	const adminSecret = "integration-admin-secret-999"
	a, _, err := auth.NewAdminAuth(adminSecret)
	if err != nil {
		t.Fatalf("NewAdminAuth: %v", err)
	}
	defer a.Zeroize()

	mgr := relay.NewManager()
	defer mgr.DestroyAll("test_cleanup")

	srv := New(a, nil, mgr, nil, testAdminPath)
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// 1. Admin creates room on hidden admin API path with ML-KEM-1024 + X25519 public keys.
	createPayload, _ := json.Marshal(relay.CreateRoomRequest{
		AdminKemPK:    base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{0x11}, relay.MLKEM1024PublicKeySize)),
		AdminX25519PK: base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{0x22}, relay.X25519PublicKeySize)),
		Config: relay.RoomConfig{
			IdleTTLSeconds:         120,
			InviteTTLSeconds:       120,
			DisconnectGraceSeconds: 30,
			MaxFileSizeMB:          20,
		},
	})
	resp := signedAdminRequest(t, ts, adminSecret, http.MethodPost, testAdminPath+"/api/rooms", createPayload)
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 Created, got %d", resp.StatusCode)
	}
	if resp.Header.Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("missing no-referrer header")
	}
	if !strings.Contains(resp.Header.Get("Cache-Control"), "no-store") {
		t.Fatalf("missing no-store Cache-Control header")
	}

	var created relay.CreateRoomResponse
	if err := json.NewDecoder(resp.Body).Decode(&created); err != nil {
		t.Fatalf("decode CreateRoomResponse: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	adminWS := dialAndAuthWS(t, ctx, ts.URL, created.RoomID, relay.RoleAdmin, created.AdminWSSecret)
	defer adminWS.CloseNow()

	claimBody, _ := json.Marshal(relay.ClaimInviteRequest{InviteToken: created.InviteToken})
	claimResp, err := http.Post(ts.URL+"/api/rooms/claim", "application/json", bytes.NewReader(claimBody))
	if err != nil {
		t.Fatalf("claim invite: %v", err)
	}
	defer claimResp.Body.Close()
	if claimResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on first claim, got %d", claimResp.StatusCode)
	}
	var claimed relay.ClaimInviteResponse
	if err := json.NewDecoder(claimResp.Body).Decode(&claimed); err != nil {
		t.Fatalf("decode claim resp: %v", err)
	}

	claimResp2, err := http.Post(ts.URL+"/api/rooms/claim", "application/json", bytes.NewReader(claimBody))
	if err != nil {
		t.Fatalf("second claim: %v", err)
	}
	claimResp2.Body.Close()
	if claimResp2.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 on second claim, got %d", claimResp2.StatusCode)
	}

	guestWS := dialAndAuthWS(t, ctx, ts.URL, claimed.RoomID, relay.RoleGuest, claimed.GuestWSSecret)
	defer guestWS.CloseNow()

	hsInit, _ := json.Marshal(relay.WSEnvelope{
		Type:    "handshake_init",
		Payload: json.RawMessage(`{"ct":"opaque-pq-ciphertext"}`),
	})
	if err := guestWS.Write(ctx, websocket.MessageText, hsInit); err != nil {
		t.Fatalf("guest write handshake_init: %v", err)
	}
	gotInit := readUntilType(t, ctx, adminWS, "handshake_init")
	if string(gotInit.Payload) != `{"ct":"opaque-pq-ciphertext"}` {
		t.Fatalf("unexpected handshake_init payload: %s", string(gotInit.Payload))
	}

	hsAck, _ := json.Marshal(relay.WSEnvelope{
		Type:    "handshake_ack",
		Payload: json.RawMessage(`{"confirm":"opaque-confirm"}`),
	})
	if err := adminWS.Write(ctx, websocket.MessageText, hsAck); err != nil {
		t.Fatalf("admin write handshake_ack: %v", err)
	}
	_ = readUntilType(t, ctx, guestWS, "handshake_ack")

	cipherFrame, _ := json.Marshal(relay.WSEnvelope{
		Type:    "cipher",
		Payload: json.RawMessage(`{"e":0,"c":0,"b":"ciphertext"}`),
	})
	if err := adminWS.Write(ctx, websocket.MessageText, cipherFrame); err != nil {
		t.Fatalf("admin write cipher: %v", err)
	}
	gotCipher := readUntilType(t, ctx, guestWS, "cipher")
	if string(gotCipher.Payload) != `{"e":0,"c":0,"b":"ciphertext"}` {
		t.Fatalf("unexpected cipher payload: %s", string(gotCipher.Payload))
	}

	destroyFrame, _ := json.Marshal(relay.WSEnvelope{Type: "destroy", Reason: "peer_exit"})
	if err := guestWS.Write(ctx, websocket.MessageText, destroyFrame); err != nil {
		t.Fatalf("guest write destroy: %v", err)
	}
	adminDestroyed := readUntilType(t, ctx, adminWS, "destroyed")
	if adminDestroyed.Reason != "peer_exit" {
		t.Fatalf("expected peer_exit, got %s", adminDestroyed.Reason)
	}

	if len(mgr.ListRooms()) != 0 {
		t.Fatalf("expected 0 rooms after peer exit")
	}
}

func TestZeroGraceImmediateDestructionOnDisconnect(t *testing.T) {
	const adminSecret = "zero-grace-secret"
	a, _, err := auth.NewAdminAuth(adminSecret)
	if err != nil {
		t.Fatalf("NewAdminAuth: %v", err)
	}
	defer a.Zeroize()

	mgr := relay.NewManager()
	defer mgr.DestroyAll("cleanup")
	ts := httptest.NewServer(New(a, nil, mgr, nil, testAdminPath).Handler())
	defer ts.Close()

	createPayload, _ := json.Marshal(relay.CreateRoomRequest{
		AdminKemPK:    base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{0x11}, relay.MLKEM1024PublicKeySize)),
		AdminX25519PK: base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{0x22}, relay.X25519PublicKeySize)),
		Config: relay.RoomConfig{
			IdleTTLSeconds:         120,
			InviteTTLSeconds:       120,
			DisconnectGraceSeconds: 0,
			MaxFileSizeMB:          10,
		},
	})
	resp := signedAdminRequest(t, ts, adminSecret, http.MethodPost, testAdminPath+"/api/rooms", createPayload)
	var created relay.CreateRoomResponse
	_ = json.NewDecoder(resp.Body).Decode(&created)
	resp.Body.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	adminWS := dialAndAuthWS(t, ctx, ts.URL, created.RoomID, relay.RoleAdmin, created.AdminWSSecret)
	defer adminWS.CloseNow()

	claimBody, _ := json.Marshal(relay.ClaimInviteRequest{InviteToken: created.InviteToken})
	claimResp, _ := http.Post(ts.URL+"/api/rooms/claim", "application/json", bytes.NewReader(claimBody))
	var claimed relay.ClaimInviteResponse
	_ = json.NewDecoder(claimResp.Body).Decode(&claimed)
	claimResp.Body.Close()

	guestWS := dialAndAuthWS(t, ctx, ts.URL, claimed.RoomID, relay.RoleGuest, claimed.GuestWSSecret)
	_ = guestWS.Close(websocket.StatusGoingAway, "tab_closed")

	destroyed := readUntilType(t, ctx, adminWS, "destroyed")
	if destroyed.Reason != "peer_disconnected" {
		t.Fatalf("expected peer_disconnected, got %s", destroyed.Reason)
	}
}

func TestOIDCLoginSubWhitelistAndSignedAPI(t *testing.T) {
	// Generate an RSA keypair for our in-process OIDC mock IdP.
	rsaKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("rsa.GenerateKey: %v", err)
	}
	pubJWK := jose.JSONWebKey{
		Key:       &rsaKey.PublicKey,
		KeyID:     "test-kid-1",
		Algorithm: string(jose.RS256),
		Use:       "sig",
	}
	signer, err := jose.NewSigner(
		jose.SigningKey{Algorithm: jose.RS256, Key: rsaKey},
		(&jose.SignerOptions{}).WithHeader(jose.HeaderKey("kid"), "test-kid-1").WithType("JWT"),
	)
	if err != nil {
		t.Fatalf("jose.NewSigner: %v", err)
	}

	type authCodeRecord struct {
		sub           string
		name          string
		nonce         string
		codeChallenge string
	}
	issuedCodes := make(map[string]authCodeRecord)
	currentSubject := "intruder-sub"
	currentName := "Intruder"

	var idp *httptest.Server
	idp = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"issuer":                 idp.URL,
				"authorization_endpoint": idp.URL + "/authorize",
				"token_endpoint":         idp.URL + "/token",
				"jwks_uri":               idp.URL + "/jwks",
				"id_token_signing_alg_values_supported": []string{"RS256"},
			})
		case "/jwks":
			_ = json.NewEncoder(w).Encode(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{pubJWK}})
		case "/authorize":
			q := r.URL.Query()
			if q.Get("code_challenge_method") != "S256" || q.Get("code_challenge") == "" {
				http.Error(w, "missing PKCE S256", http.StatusBadRequest)
				return
			}
			code := "code-" + strconv.FormatInt(time.Now().UnixNano(), 10)
			issuedCodes[code] = authCodeRecord{
				sub:           currentSubject,
				name:          currentName,
				nonce:         q.Get("nonce"),
				codeChallenge: q.Get("code_challenge"),
			}
			cb, _ := url.Parse(q.Get("redirect_uri"))
			params := cb.Query()
			params.Set("code", code)
			params.Set("state", q.Get("state"))
			cb.RawQuery = params.Encode()
			http.Redirect(w, r, cb.String(), http.StatusFound)
		case "/token":
			_ = r.ParseForm()
			rec, ok := issuedCodes[r.FormValue("code")]
			if !ok {
				http.Error(w, "invalid code", http.StatusBadRequest)
				return
			}
			// Verify PKCE S256 code_verifier matches code_challenge!
			verifierSum := sha256.Sum256([]byte(r.FormValue("code_verifier")))
			if base64.RawURLEncoding.EncodeToString(verifierSum[:]) != rec.codeChallenge {
				http.Error(w, "pkce mismatch", http.StatusBadRequest)
				return
			}
			now := time.Now()
			claimsBytes, _ := json.Marshal(map[string]any{
				"iss":   idp.URL,
				"sub":   rec.sub,
				"aud":   "star-client",
				"exp":   now.Add(10 * time.Minute).Unix(),
				"iat":   now.Unix(),
				"nonce": rec.nonce,
				"name":  rec.name,
			})
			jwsObj, err := signer.Sign(claimsBytes)
			if err != nil {
				http.Error(w, "sign error", http.StatusInternalServerError)
				return
			}
			idTokenStr, _ := jwsObj.CompactSerialize()
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"access_token": "mock-access-token",
				"token_type":   "Bearer",
				"expires_in":   600,
				"id_token":     idTokenStr,
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer idp.Close()

	oidcAuth, err := auth.NewOIDCAuth(context.Background(), auth.OIDCOptions{
		ProviderName:      "TestSSO",
		IssuerURL:         idp.URL,
		ClientID:          "star-client",
		ClientSecret:      "star-client-secret",
		AllowedSubs:       []string{"admin-alice-sub"},
		SessionTTLSeconds: 3600,
		HTTPClient:        idp.Client(),
	})
	if err != nil {
		t.Fatalf("NewOIDCAuth: %v", err)
	}
	defer oidcAuth.Zeroize()

	mgr := relay.NewManager()
	defer mgr.DestroyAll("cleanup")
	fakeStatic := fstest.MapFS{
		"index.html": {Data: []byte(`<!doctype html><html><head><title>Star</title></head><body></body></html>`)},
	}
	ts := httptest.NewServer(New(nil, oidcAuth, mgr, fakeStatic, testAdminPath).Handler())
	defer ts.Close()

	// 1. Admin entry injects OIDC auth mode metadata, and password /api/verify is disabled (404).
	entryResp, err := http.Get(ts.URL + testAdminPath)
	if err != nil {
		t.Fatalf("GET admin entry: %v", err)
	}
	entryHTML, _ := io.ReadAll(entryResp.Body)
	entryResp.Body.Close()
	if !strings.Contains(string(entryHTML), `name="star-auth-mode" content="oidc"`) ||
		!strings.Contains(string(entryHTML), `name="star-oidc-provider" content="TestSSO"`) {
		t.Fatalf("expected OIDC meta tags in admin entry HTML, got %s", string(entryHTML))
	}
	verifyResp, _ := http.Post(ts.URL+testAdminPath+"/api/verify", "application/json", strings.NewReader("{}"))
	verifyResp.Body.Close()
	if verifyResp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected /api/verify to be 404 in OIDC mode, got %d", verifyResp.StatusCode)
	}

	// 2. Non-whitelisted subject must be rejected with ?auth_err=forbidden.
	jar1, _ := cookiejar.New(nil)
	client1 := &http.Client{Jar: jar1}
	respDenied, err := client1.Get(ts.URL + testAdminPath + "/oidc/login")
	if err != nil {
		t.Fatalf("OIDC login (denied user): %v", err)
	}
	respDenied.Body.Close()
	if respDenied.Request.URL.Query().Get("auth_err") != "forbidden" {
		t.Fatalf("expected auth_err=forbidden for non-whitelisted sub, got URL %s", respDenied.Request.URL.String())
	}

	// 3. Whitelisted subject logs in, retrieves csrfKey via /api/session, creates a room, then logs out.
	currentSubject = "admin-alice-sub"
	currentName = "Alice Admin"
	jar2, _ := cookiejar.New(nil)
	client2 := &http.Client{Jar: jar2}
	respOK, err := client2.Get(ts.URL + testAdminPath + "/oidc/login")
	if err != nil {
		t.Fatalf("OIDC login (allowed user): %v", err)
	}
	respOK.Body.Close()
	if respOK.Request.URL.Path != testAdminPath || respOK.Request.URL.Query().Get("auth_err") != "" {
		t.Fatalf("expected clean redirect to %s, got %s", testAdminPath, respOK.Request.URL.String())
	}

	sessResp, err := client2.Get(ts.URL + testAdminPath + "/api/session")
	if err != nil {
		t.Fatalf("GET /api/session: %v", err)
	}
	var sessData struct {
		Authenticated bool   `json:"authenticated"`
		Subject       string `json:"subject"`
		DisplayName   string `json:"displayName"`
		CSRFKey       string `json:"csrfKey"`
	}
	_ = json.NewDecoder(sessResp.Body).Decode(&sessData)
	sessResp.Body.Close()
	if !sessData.Authenticated || sessData.Subject != "admin-alice-sub" || sessData.CSRFKey == "" {
		t.Fatalf("unexpected OIDC session payload: %+v", sessData)
	}

	// Use the OIDC session cookie + HMAC-SHA-512(csrfKey) to create a room.
	createPayload, _ := json.Marshal(relay.CreateRoomRequest{
		AdminKemPK:    base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{0x33}, relay.MLKEM1024PublicKeySize)),
		AdminX25519PK: base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{0x44}, relay.X25519PublicKeySize)),
		Config: relay.RoomConfig{
			IdleTTLSeconds:         120,
			InviteTTLSeconds:       120,
			DisconnectGraceSeconds: 30,
			MaxFileSizeMB:          10,
		},
	})
	nonceSeq := 0
	doSigned := func(method, reqPath string, body []byte) *http.Response {
		nonceSeq++
		tsMillis := strconv.FormatInt(time.Now().UnixMilli(), 10)
		nonce := "oidc-nonce-unique-" + strconv.Itoa(nonceSeq) + "-" + strconv.FormatInt(time.Now().UnixNano(), 10)
		sig := auth.SignRequest([]byte(sessData.CSRFKey), method, reqPath, tsMillis, nonce, body)
		req, _ := http.NewRequest(method, ts.URL+reqPath, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(auth.HeaderTimestamp, tsMillis)
		req.Header.Set(auth.HeaderNonce, nonce)
		req.Header.Set(auth.HeaderSignature, sig)
		r, err := client2.Do(req)
		if err != nil {
			t.Fatalf("signed OIDC API %s %s: %v", method, reqPath, err)
		}
		return r
	}

	createResp := doSigned(http.MethodPost, testAdminPath+"/api/rooms", createPayload)
	createResp.Body.Close()
	if createResp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 Created via OIDC session, got %d", createResp.StatusCode)
	}

	// Logout revokes OIDC session; subsequent signed API request must return 401.
	logoutResp := doSigned(http.MethodPost, testAdminPath+"/api/logout", []byte("{}"))
	logoutResp.Body.Close()
	if logoutResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on logout, got %d", logoutResp.StatusCode)
	}
	afterLogout := doSigned(http.MethodGet, testAdminPath+"/api/rooms", nil)
	afterLogout.Body.Close()
	if afterLogout.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 after OIDC logout, got %d", afterLogout.StatusCode)
	}
}
