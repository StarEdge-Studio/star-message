package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadOrInitPersistsAdminPathAndSecret(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.json")

	// First boot creates config.json with auto-generated admin_path & admin_secret.
	res1, err := LoadOrInit(cfgPath, Overrides{})
	if err != nil {
		t.Fatalf("first LoadOrInit failed: %v", err)
	}
	if !res1.CreatedNewFile || !res1.Persisted {
		t.Fatalf("expected new persisted config file, got created=%v persisted=%v", res1.CreatedNewFile, res1.Persisted)
	}
	if !res1.PathGenerated || !res1.SecretGenerated {
		t.Fatalf("expected generated path and secret")
	}
	if res1.Config.AdminPath == "" || res1.Config.AdminSecret == "" {
		t.Fatalf("expected non-empty generated path and secret")
	}

	// Second boot must reload the exact same admin_path and admin_secret.
	res2, err := LoadOrInit(cfgPath, Overrides{})
	if err != nil {
		t.Fatalf("second LoadOrInit failed: %v", err)
	}
	if res2.CreatedNewFile || res2.PathGenerated || res2.SecretGenerated {
		t.Fatalf("expected reload without regenerating credentials")
	}
	if res2.Config.AdminPath != res1.Config.AdminPath {
		t.Fatalf("admin_path changed across reload: %s vs %s", res1.Config.AdminPath, res2.Config.AdminPath)
	}
	if res2.Config.AdminSecret != res1.Config.AdminSecret {
		t.Fatalf("admin_secret changed across reload")
	}
}

func TestOIDCConfigRequiresNonEmptySubWhitelist(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "config.json")

	// Fail closed when oidc.enabled=true and allowed_subs is empty.
	badJSON := `{
		"addr": ":8443",
		"admin_path": "/my-panel",
		"oidc": {
			"enabled": true,
			"issuer_url": "https://idp.example.com",
			"client_id": "cid",
			"allowed_subs": []
		}
	}`
	if err := os.WriteFile(cfgPath, []byte(badJSON), 0o600); err != nil {
		t.Fatalf("write bad config: %v", err)
	}
	if _, err := LoadOrInit(cfgPath, Overrides{}); err == nil {
		t.Fatal("expected error when oidc.enabled=true with empty allowed_subs")
	}

	// Valid OIDC config normalizes scopes and deduplicates allowed_subs.
	goodJSON := `{
		"addr": ":8443",
		"admin_path": "/my-panel",
		"oidc": {
			"enabled": true,
			"provider_name": "Authentik",
			"issuer_url": "https://idp.example.com",
			"client_id": "cid",
			"client_secret": "csec",
			"scopes": ["email"],
			"allowed_subs": [" sub-1 ", "sub-1", "sub-2"]
		}
	}`
	if err := os.WriteFile(cfgPath, []byte(goodJSON), 0o600); err != nil {
		t.Fatalf("write good config: %v", err)
	}
	res, err := LoadOrInit(cfgPath, Overrides{})
	if err != nil {
		t.Fatalf("expected valid OIDC config, got %v", err)
	}
	if !res.Config.OIDCEnabled() {
		t.Fatal("expected OIDCEnabled() true")
	}
	if len(res.Config.OIDC.AllowedSubs) != 2 || res.Config.OIDC.AllowedSubs[0] != "sub-1" {
		t.Fatalf("unexpected normalized allowed_subs: %v", res.Config.OIDC.AllowedSubs)
	}
	if res.Config.OIDC.Scopes[0] != "openid" {
		t.Fatalf("expected openid scope to be prepended, got %v", res.Config.OIDC.Scopes)
	}
}
