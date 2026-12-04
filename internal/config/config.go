package config

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"star-message/internal/auth"
)

const (
	DefaultConfigPath     = "config.json"
	DefaultAddr           = ":8443"
	DefaultOIDCSessionTTL = 8 * 3600 // 8 hours
)

type OIDCConfig struct {
	Enabled           bool     `json:"enabled"`
	ProviderName      string   `json:"provider_name,omitempty"`
	IssuerURL         string   `json:"issuer_url"`
	ClientID          string   `json:"client_id"`
	ClientSecret      string   `json:"client_secret"`
	RedirectURL       string   `json:"redirect_url,omitempty"`
	Scopes            []string `json:"scopes,omitempty"`
	AllowedSubs       []string `json:"allowed_subs"`
	SessionTTLSeconds int      `json:"session_ttl_seconds,omitempty"`
}

type Config struct {
	Addr           string      `json:"addr"`
	AdminPath      string      `json:"admin_path"`
	AdminSecret    string      `json:"admin_secret"`
	ClientIPHeader string      `json:"client_ip_header,omitempty"`
	TLSCert        string      `json:"tls_cert,omitempty"`
	TLSKey         string      `json:"tls_key,omitempty"`
	OIDC           *OIDCConfig `json:"oidc,omitempty"`
}

type Overrides struct {
	Addr           string
	AdminPath      string
	AdminSecret    string
	ClientIPHeader string
	TLSCert        string
	TLSKey         string
}

type LoadResult struct {
	Config          Config
	ConfigPath      string
	CreatedNewFile  bool
	Persisted       bool
	PersistWarning  string
	PathGenerated   bool
	SecretGenerated bool
}

// LoadOrInit reads config.json if present, applies explicit CLI/env overrides,
// generates and persists missing admin_path / admin_secret with 0600 permissions,
// and validates OIDC configuration (fail-closed on empty allowed_subs).
func LoadOrInit(configPath string, ov Overrides) (*LoadResult, error) {
	if strings.TrimSpace(configPath) == "" {
		configPath = DefaultConfigPath
	}

	var cfg Config
	fileExists := false

	raw, err := os.ReadFile(configPath)
	if err == nil {
		fileExists = true
		if len(strings.TrimSpace(string(raw))) > 0 {
			if err := json.Unmarshal(raw, &cfg); err != nil {
				clear(raw)
				return nil, fmt.Errorf("parse config file %s: %w", configPath, err)
			}
		}
		clear(raw)
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("read config file %s: %w", configPath, err)
	}

	// Track whether newly generated or overridden credentials should be persisted.
	needsPersist := !fileExists

	if strings.TrimSpace(ov.Addr) != "" {
		cfg.Addr = strings.TrimSpace(ov.Addr)
	}
	if strings.TrimSpace(cfg.Addr) == "" {
		cfg.Addr = DefaultAddr
	}

	if strings.TrimSpace(ov.TLSCert) != "" {
		cfg.TLSCert = strings.TrimSpace(ov.TLSCert)
	}
	if strings.TrimSpace(ov.TLSKey) != "" {
		cfg.TLSKey = strings.TrimSpace(ov.TLSKey)
	}
	if strings.TrimSpace(ov.ClientIPHeader) != "" {
		cfg.ClientIPHeader = strings.TrimSpace(ov.ClientIPHeader)
	}

	if strings.TrimSpace(ov.AdminPath) != "" {
		if ov.AdminPath != cfg.AdminPath {
			needsPersist = true
		}
		cfg.AdminPath = strings.TrimSpace(ov.AdminPath)
	}

	resolvedPath, pathGenerated, err := auth.ResolveAdminPath(cfg.AdminPath)
	if err != nil {
		return nil, fmt.Errorf("admin_path: %w", err)
	}
	if resolvedPath != cfg.AdminPath || pathGenerated {
		cfg.AdminPath = resolvedPath
		needsPersist = true
	}

	if strings.TrimSpace(ov.AdminSecret) != "" {
		if ov.AdminSecret != cfg.AdminSecret {
			needsPersist = true
		}
		cfg.AdminSecret = strings.TrimSpace(ov.AdminSecret)
	}

	secretGenerated := false
	if strings.TrimSpace(cfg.AdminSecret) == "" {
		secRaw := make([]byte, 32)
		if _, err := rand.Read(secRaw); err != nil {
			return nil, fmt.Errorf("generate admin_secret: %w", err)
		}
		cfg.AdminSecret = base64.RawURLEncoding.EncodeToString(secRaw)
		clear(secRaw)
		secretGenerated = true
		needsPersist = true
	}

	// Normalize & validate OIDC configuration if present.
	if cfg.OIDC != nil && cfg.OIDC.Enabled {
		if err := normalizeAndValidateOIDC(cfg.OIDC); err != nil {
			return nil, err
		}
	}

	res := &LoadResult{
		Config:          cfg,
		ConfigPath:      configPath,
		CreatedNewFile:  !fileExists,
		PathGenerated:   pathGenerated,
		SecretGenerated: secretGenerated,
	}

	if needsPersist {
		if err := saveConfigAtomic(configPath, cfg); err != nil {
			// Gracefully tolerate read-only containers (e.g. docker --read-only).
			res.PersistWarning = fmt.Sprintf("could not persist %s (%v); running with in-memory config", configPath, err)
		} else {
			res.Persisted = true
		}
	}

	return res, nil
}

func (c *Config) OIDCEnabled() bool {
	return c.OIDC != nil && c.OIDC.Enabled
}

func normalizeAndValidateOIDC(o *OIDCConfig) error {
	o.IssuerURL = strings.TrimSpace(o.IssuerURL)
	o.ClientID = strings.TrimSpace(o.ClientID)
	o.ClientSecret = strings.TrimSpace(o.ClientSecret)
	o.RedirectURL = strings.TrimSpace(o.RedirectURL)
	o.ProviderName = strings.TrimSpace(o.ProviderName)

	if o.ProviderName == "" {
		o.ProviderName = "OIDC"
	}
	if o.IssuerURL == "" {
		return errors.New("oidc.issuer_url is required when oidc.enabled is true")
	}
	if o.ClientID == "" {
		return errors.New("oidc.client_id is required when oidc.enabled is true")
	}

	// Clean and deduplicate allowed_subs; fail-closed if empty so no unintended user can log in.
	cleanSubs := make([]string, 0, len(o.AllowedSubs))
	seen := make(map[string]struct{}, len(o.AllowedSubs))
	for _, s := range o.AllowedSubs {
		trimmed := strings.TrimSpace(s)
		if trimmed == "" {
			continue
		}
		if _, dup := seen[trimmed]; !dup {
			seen[trimmed] = struct{}{}
			cleanSubs = append(cleanSubs, trimmed)
		}
	}
	if len(cleanSubs) == 0 {
		return errors.New("oidc.allowed_subs must contain at least one allowed subject (sub) when oidc.enabled is true")
	}
	o.AllowedSubs = cleanSubs

	if len(o.Scopes) == 0 {
		o.Scopes = []string{"openid", "profile", "email"}
	} else {
		hasOpenID := false
		for _, sc := range o.Scopes {
			if sc == "openid" {
				hasOpenID = true
				break
			}
		}
		if !hasOpenID {
			o.Scopes = append([]string{"openid"}, o.Scopes...)
		}
	}

	if o.SessionTTLSeconds <= 0 {
		o.SessionTTLSeconds = DefaultOIDCSessionTTL
	}
	if o.SessionTTLSeconds < 300 {
		o.SessionTTLSeconds = 300
	}
	if o.SessionTTLSeconds > 7*24*3600 {
		o.SessionTTLSeconds = 7 * 24 * 3600
	}
	return nil
}

func saveConfigAtomic(path string, cfg Config) error {
	dir := filepath.Dir(path)
	if dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
	}

	out, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	out = append(out, '\n')
	defer clear(out)

	tmpPath := path + ".tmp"
	if err := os.WriteFile(tmpPath, out, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}
