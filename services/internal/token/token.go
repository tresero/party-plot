// Package token checks the app's own 8-hour HS256 tokens (made by auth_private.token_for in the
// database), for the Go services that act for a signed-in person.
package token

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Claims are the parts of a token the services use: who is signed in (the token's sub).
type Claims struct {
	UserID [16]byte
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
		Sub string `json:"sub"`
		Iss string `json:"iss"`
		Exp int64  `json:"exp"`
	}
	if json.Unmarshal(payload, &c) != nil || c.Iss != "partyplot" || now.Unix() >= c.Exp {
		return Claims{}, false
	}
	id, err := uuid.Parse(c.Sub)
	if err != nil {
		return Claims{}, false
	}
	return Claims{UserID: id}, true
}

// Bearer checks an Authorization header ("Bearer <token>").
func Bearer(key []byte, header string, now time.Time) (Claims, bool) {
	tok, ok := strings.CutPrefix(header, "Bearer ")
	if !ok {
		return Claims{}, false
	}
	return Verify(key, tok, now)
}
