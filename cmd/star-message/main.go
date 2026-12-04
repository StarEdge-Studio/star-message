package main

import (
	"context"
	"crypto/tls"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"star-message/internal/auth"
	"star-message/internal/config"
	"star-message/internal/relay"
	"star-message/internal/server"
	"star-message/web"
)

var version = "dev"

func main() {
	showVersion := flag.Bool("version", false, "Print version and exit")
	configFlag := flag.String("config", envOrDefault("STAR_CONFIG", config.DefaultConfigPath), "Path to persistent JSON config file")
	addrFlag := flag.String("addr", os.Getenv("STAR_ADDR"), "Override listen address (default :8443)")
	certFlag := flag.String("tls-cert", os.Getenv("STAR_TLS_CERT"), "Override TLS certificate PEM path")
	keyFlag := flag.String("tls-key", os.Getenv("STAR_TLS_KEY"), "Override TLS private key PEM path")
	secretFlag := flag.String("admin-secret", os.Getenv("STAR_ADMIN_SECRET"), "Override admin secret")
	adminPathFlag := flag.String("admin-path", os.Getenv("STAR_ADMIN_PATH"), "Override hidden admin console path")
	clientIPHeaderFlag := flag.String("client-ip-header", os.Getenv("STAR_CLIENT_IP_HEADER"), "Trusted proxy client IP header (e.g. CF-Connecting-IP, X-Real-IP)")
	flag.Parse()

	if *showVersion {
		fmt.Println("star-message", version)
		return
	}

	loaded, err := config.LoadOrInit(*configFlag, config.Overrides{
		Addr:           *addrFlag,
		AdminPath:      *adminPathFlag,
		AdminSecret:    *secretFlag,
		ClientIPHeader: *clientIPHeaderFlag,
		TLSCert:        *certFlag,
		TLSKey:         *keyFlag,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "failed to load config: %v\n", err)
		os.Exit(1)
	}
	cfg := loaded.Config

	var adminAuth *auth.AdminAuth
	var oidcAuth *auth.OIDCAuth

	if cfg.OIDCEnabled() {
		discCtx, discCancel := context.WithTimeout(context.Background(), 15*time.Second)
		oidcAuth, err = auth.NewOIDCAuth(discCtx, auth.OIDCOptions{
			ProviderName:      cfg.OIDC.ProviderName,
			IssuerURL:         cfg.OIDC.IssuerURL,
			ClientID:          cfg.OIDC.ClientID,
			ClientSecret:      cfg.OIDC.ClientSecret,
			RedirectURL:       cfg.OIDC.RedirectURL,
			Scopes:            cfg.OIDC.Scopes,
			AllowedSubs:       cfg.OIDC.AllowedSubs,
			SessionTTLSeconds: cfg.OIDC.SessionTTLSeconds,
		})
		discCancel()
		if err != nil {
			fmt.Fprintf(os.Stderr, "failed to initialize OIDC auth: %v\n", err)
			os.Exit(1)
		}
		defer oidcAuth.Zeroize()
	} else {
		adminAuth, _, err = auth.NewAdminAuth(cfg.AdminSecret)
		if err != nil {
			fmt.Fprintf(os.Stderr, "failed to initialize admin auth: %v\n", err)
			os.Exit(1)
		}
		if cfg.ClientIPHeader != "" {
			adminAuth.SetClientIPHeader(cfg.ClientIPHeader)
		}
		defer adminAuth.Zeroize()
	}

	assets, err := web.Assets()
	if err != nil {
		fmt.Fprintf(os.Stderr, "failed to load embedded frontend: %v\n", err)
		os.Exit(1)
	}

	manager := relay.NewManager()
	defer manager.DestroyAll("server_shutdown")

	srv := server.New(adminAuth, oidcAuth, manager, assets, cfg.AdminPath)

	httpServer := &http.Server{
		Addr:              cfg.Addr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    32 * 1024,
	}

	if cfg.TLSCert != "" && cfg.TLSKey != "" {
		httpServer.TLSConfig = &tls.Config{
			MinVersion: tls.VersionTLS13,
			CurvePreferences: []tls.CurveID{
				tls.X25519MLKEM768,
				tls.X25519,
			},
		}
	}

	scheme := "http"
	if httpServer.TLSConfig != nil {
		scheme = "https"
	}
	displayHost := cfg.Addr
	if strings.HasPrefix(displayHost, ":") {
		displayHost = "127.0.0.1" + displayHost
	}

	fmt.Printf("Star Message %s listening on %s://%s\n", version, scheme, cfg.Addr)
	fmt.Println("Relay storage : PURE-RAM / ZERO-DISK / ZERO-LOG")
	if loaded.PersistWarning != "" {
		fmt.Fprintf(os.Stderr, "Warning: %s\n", loaded.PersistWarning)
	} else if loaded.Persisted {
		fmt.Printf("Config file   : %s (saved)\n", loaded.ConfigPath)
	} else {
		fmt.Printf("Config file   : %s (loaded)\n", loaded.ConfigPath)
	}
	fmt.Println("================================================================")
	fmt.Printf("ADMIN CONSOLE : %s://%s%s\n", scheme, displayHost, cfg.AdminPath)
	if cfg.OIDCEnabled() {
		cbURL := cfg.OIDC.RedirectURL
		if cbURL == "" {
			cbURL = fmt.Sprintf("%s://%s%s/oidc/callback", scheme, displayHost, cfg.AdminPath)
		}
		fmt.Printf("ADMIN AUTH    : OIDC (%s, %d allowed sub(s))\n", cfg.OIDC.ProviderName, len(cfg.OIDC.AllowedSubs))
		fmt.Printf("OIDC CALLBACK : %s\n", cbURL)
	} else {
		fmt.Printf("ADMIN AUTH    : Secret (HMAC-SHA-512)\n")
		fmt.Printf("ADMIN SECRET  : %s\n", cfg.AdminSecret)
	}
	fmt.Println("================================================================")

	errCh := make(chan error, 1)
	go func() {
		if httpServer.TLSConfig != nil {
			errCh <- httpServer.ListenAndServeTLS(cfg.TLSCert, cfg.TLSKey)
		} else {
			errCh <- httpServer.ListenAndServe()
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	select {
	case sig := <-sigCh:
		fmt.Printf("\nReceived %s: wiping all in-memory sessions and shutting down...\n", sig)
	case err := <-errCh:
		if err != nil && err != http.ErrServerClosed {
			fmt.Fprintf(os.Stderr, "server error: %v\n", err)
			os.Exit(1)
		}
		return
	}

	manager.DestroyAll("server_shutdown")
	if oidcAuth != nil {
		oidcAuth.Zeroize()
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(ctx)
	fmt.Println("All ephemeral sessions zeroized. Shutdown complete.")
}

func envOrDefault(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
