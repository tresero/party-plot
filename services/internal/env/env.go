// Package env reads a service's settings: environment variables (from its /etc/*/*.env file) and
// files systemd hands over as credentials ($CREDENTIALS_DIRECTORY/<name>).
package env

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"
)

// Reader wraps os.Getenv and os.ReadFile (swapped out in tests).
type Reader struct {
	Getenv   func(string) string
	ReadFile func(string) ([]byte, error)
}

// Get returns the variable, trimmed, or def when it's empty.
func (r Reader) Get(name, def string) string {
	if v := strings.TrimSpace(r.Getenv(name)); v != "" {
		return v
	}
	return def
}

// CredentialPath is the file named by the variable override, else the systemd credential
// called name, else "".
func (r Reader) CredentialPath(override, name string) string {
	if p := r.Get(override, ""); p != "" {
		return p
	}
	if dir := r.Get("CREDENTIALS_DIRECTORY", ""); dir != "" {
		return filepath.Join(dir, name)
	}
	return ""
}

// JWTKey reads the site's HS256 key (credential jwt-hs256.key, or the file in the override variable).
func (r Reader) JWTKey(override string) ([]byte, error) {
	path := r.CredentialPath(override, "jwt-hs256.key")
	if path == "" {
		return nil, errors.New("no JWT key file (systemd credential jwt-hs256.key or " + override + ")")
	}
	b, err := r.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read JWT key: %w", err)
	}
	key := []byte(strings.TrimSpace(string(b)))
	if len(key) == 0 {
		return nil, errors.New("JWT key file is empty")
	}
	return key, nil
}

// ParseEnvFile reads KEY=VALUE lines (# comments, optional quotes), as systemd's EnvironmentFile does.
func ParseEnvFile(b []byte) map[string]string {
	out := map[string]string{}
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		k, v, ok := strings.Cut(line, "=")
		if !ok || strings.HasPrefix(line, "#") {
			continue
		}
		v = strings.TrimSpace(v)
		if len(v) >= 2 && (v[0] == '"' || v[0] == '\'') && v[len(v)-1] == v[0] {
			v = v[1 : len(v)-1]
		}
		out[strings.TrimSpace(k)] = v
	}
	return out
}
