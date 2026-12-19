package tests

import (
	"encoding/base64"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"partyplot/services/internal/token"
)

func TestVerifyToken(t *testing.T) {
	now := time.Now()
	good := signed(jwtKey, ours(annID, now.Add(time.Hour)))
	if c, ok := token.Verify(jwtKey, good, now); !ok || c.UserID != annID {
		t.Fatalf("good token: %+v %v", c, ok)
	}
	noneAlg := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none"}`)) + "." + strings.Split(good, ".")[1] + "."
	for name, tok := range map[string]string{
		"expired":   signed(jwtKey, ours(annID, now.Add(-time.Second))),
		"wrong key": signed([]byte("nope"), ours(annID, now.Add(time.Hour))),
		"alg none":  noneAlg,
		"no sub":    signed(jwtKey, map[string]any{"iss": "partyplot", "exp": now.Add(time.Hour).Unix()}),
		"bad sub":   signed(jwtKey, map[string]any{"iss": "partyplot", "sub": "ann@example.org", "exp": now.Add(time.Hour).Unix()}),
		"not ours":  signed(jwtKey, map[string]any{"iss": "accounts.google.com", "sub": uuid.UUID(annID).String(), "exp": now.Add(time.Hour).Unix()}),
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
	good := signed(jwtKey, ours(annID, now.Add(time.Hour)))
	if c, ok := token.Bearer(jwtKey, "Bearer "+good, now); !ok || c.UserID != annID {
		t.Fatalf("bearer: %+v %v", c, ok)
	}
	if _, ok := token.Bearer(jwtKey, good, now); ok {
		t.Fatal("header without Bearer accepted")
	}
}
