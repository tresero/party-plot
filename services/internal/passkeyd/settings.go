package passkeyd

import (
	"errors"
	"io"
	"strings"

	"partyplot/services/internal/env"
)

var errEOF = io.EOF

// Settings are Config plus where to listen (host:port, or a Unix socket path) and how to reach the database.
type Settings struct {
	Config
	Listen string
	DB     string
}

// SettingsFromEnv reads PASSKEY_* variables (from /etc/partyplot/passkey.env) and the JWT key, which
// systemd hands over as a credential ($CREDENTIALS_DIRECTORY/jwt-hs256.key) unless
// PASSKEY_JWT_KEY_FILE names another file.
func SettingsFromEnv(getenv func(string) string, readFile func(string) ([]byte, error)) (Settings, error) {
	e := env.Reader{Getenv: getenv, ReadFile: readFile}
	s := Settings{
		Config: Config{RPID: e.Get("PASSKEY_RP_ID", ""), RPName: e.Get("PASSKEY_RP_NAME", "")},
		Listen: e.Get("PASSKEY_LISTEN", "127.0.0.1:3004"),
		DB:     e.Get("PASSKEY_DB", ""),
	}
	for _, o := range strings.Split(e.Get("PASSKEY_ORIGINS", ""), ",") {
		if o = strings.TrimSpace(o); o != "" {
			s.Origins = append(s.Origins, o)
		}
	}
	if s.RPID == "" || s.RPName == "" || len(s.Origins) == 0 || s.DB == "" {
		return s, errors.New("set PASSKEY_RP_ID, PASSKEY_RP_NAME, PASSKEY_ORIGINS and PASSKEY_DB")
	}
	key, err := e.JWTKey("PASSKEY_JWT_KEY_FILE")
	s.JWTKey = key
	return s, err
}
