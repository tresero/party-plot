// Package token checks the app's own 8-hour HS256 tokens (made by auth_private.token_for in the
// database), for the Go services that act for a signed-in editor.
package token

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"strings"
	"time"
)

// Claims are the parts of a token the services use.
type Claims struct {
	Email string `json:"email"`
	Role  string `json:"role"` // partyplot_editor or partyplot_superadmin
}

// Verify checks the signature, issuer and expiry of one of the site's own tokens.
func Verify(key []byte, tok string, now time.Time) (Claims, bool) {
	parts := strings.Split(tok, ".")
	if len(parts) != 3 {
		return Claims{}, false
	}
	header, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return Claims{}, false
	}
	var h struct{ Alg string }
	if json.Unmarshal(header, &h) != nil || h.Alg != "HS256" {
		return Claims{}, false
	}
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(parts[0] + "." + parts[1]))
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || !hmac.Equal(sig, mac.Sum(nil)) {
		return Claims{}, false
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return Claims{}, false
	}
	var c struct {
		Claims
		Iss string `json:"iss"`
		Exp int64  `json:"exp"`
	}
	if json.Unmarshal(payload, &c) != nil || c.Iss != "partyplot" || c.Email == "" || now.Unix() >= c.Exp {
		return Claims{}, false
	}
	return c.Claims, true
}

// Bearer checks an Authorization header ("Bearer <token>").
func Bearer(key []byte, header string, now time.Time) (Claims, bool) {
	tok, ok := strings.CutPrefix(header, "Bearer ")
	if !ok {
		return Claims{}, false
	}
	return Verify(key, tok, now)
}
