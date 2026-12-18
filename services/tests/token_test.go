package tests

import (
	"encoding/base64"
	"strings"
	"testing"
	"time"

	"partyplot/services/internal/token"
)

func TestVerifyToken(t *testing.T) {
	now := time.Now()
	good := signed(jwtKey, ours("ann@example.org", now.Add(time.Hour)))
	if c, ok := token.Verify(jwtKey, good, now); !ok || c.Email != "ann@example.org" || c.Role != "partyplot_editor" {
		t.Fatalf("good token: %+v %v", c, ok)
	}
	noneAlg := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none"}`)) + "." + strings.Split(good, ".")[1] + "."
	for name, tok := range map[string]string{
		"expired":   signed(jwtKey, ours("ann@example.org", now.Add(-time.Second))),
		"wrong key": signed([]byte("nope"), ours("ann@example.org", now.Add(time.Hour))),
		"alg none":  noneAlg,
		"no email":  signed(jwtKey, map[string]any{"iss": "partyplot", "role": "editor", "exp": now.Add(time.Hour).Unix()}),
		"not ours":  signed(jwtKey, map[string]any{"iss": "accounts.google.com", "email": "a@example.org", "role": "editor", "exp": now.Add(time.Hour).Unix()}),
		"two parts": "a.b",
		"empty":     "",
	} {
		if _, ok := token.Verify(jwtKey, tok, now); ok {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestBearer(t *testing.T) {
	now := time.Now()
	good := signed(jwtKey, ours("ann@example.org", now.Add(time.Hour)))
	if c, ok := token.Bearer(jwtKey, "Bearer "+good, now); !ok || c.Email != "ann@example.org" {
		t.Fatalf("bearer: %+v %v", c, ok)
	}
	if _, ok := token.Bearer(jwtKey, good, now); ok {
		t.Fatal("header without Bearer accepted")
	}
}
