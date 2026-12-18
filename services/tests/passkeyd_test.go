// Tests for passkeyd: full passkey ceremonies with a virtual authenticator against an in-memory store.
// The database functions behind the real store are tested in db/tests/003-passkeys.sql.
package tests

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	vw "github.com/descope/virtualwebauthn"
	"github.com/go-webauthn/webauthn/webauthn"

	"partyplot/services/internal/passkeyd"
)

const origin = "https://studio.mayulienterprises.com"

var (
	jwtKey = []byte("test-secret")
	rp     = vw.RelyingParty{ID: "mayulienterprises.com", Name: "Party Plot", Origin: origin}
	annID  = [16]byte{1}
	edID   = [16]byte{2}
)

// ---- in-memory store ------------------------------------------------------------------------

type storedCred struct {
	owner [16]byte
	cred  webauthn.Credential
}

type fakeStore struct {
	mu       sync.Mutex
	users    map[[16]byte]*passkeyd.User
	inactive map[[16]byte]bool
	invites  map[string][16]byte
	creds    map[string]storedCred
}

func newStore() *fakeStore {
	return &fakeStore{
		users: map[[16]byte]*passkeyd.User{
			annID: {ID: annID, Email: "ann@example.org", Name: "Ann"},
			edID:  {ID: edID, Email: "ed@example.org", Name: "Ed"},
		},
		inactive: map[[16]byte]bool{},
		invites:  map[string][16]byte{"invite-ann": annID},
		creds:    map[string]storedCred{},
	}
}

func (s *fakeStore) withCreds(id [16]byte) (*passkeyd.User, error) {
	u, ok := s.users[id]
	if !ok || s.inactive[id] {
		return nil, passkeyd.ErrNotFound
	}
	out := *u
	out.Credentials = nil
	for _, c := range s.creds {
		if c.owner == id {
			out.Credentials = append(out.Credentials, c.cred)
		}
	}
	return &out, nil
}

func (s *fakeStore) UserByInvite(_ context.Context, token string) (*passkeyd.User, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	id, ok := s.invites[token]
	if !ok {
		return nil, passkeyd.ErrNotFound
	}
	return s.withCreds(id)
}

func (s *fakeStore) UserByEmail(_ context.Context, email string) (*passkeyd.User, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, u := range s.users {
		if u.Email == strings.ToLower(email) {
			return s.withCreds(id)
		}
	}
	return nil, passkeyd.ErrNotFound
}

func (s *fakeStore) UserByID(_ context.Context, id [16]byte) (*passkeyd.User, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.withCreds(id)
}

func (s *fakeStore) Credential(_ context.Context, credID []byte) ([16]byte, webauthn.Credential, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.creds[string(credID)]
	if !ok {
		return [16]byte{}, webauthn.Credential{}, passkeyd.ErrNotFound
	}
	return c.owner, c.cred, nil
}

func (s *fakeStore) AddPasskey(_ context.Context, userID [16]byte, cred webauthn.Credential, invite *string) (json.RawMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if invite != nil {
		if owner, ok := s.invites[*invite]; !ok || owner != userID {
			return nil, errors.New("invite is not valid")
		}
		delete(s.invites, *invite)
	}
	s.creds[string(cred.ID)] = storedCred{owner: userID, cred: cred}
	return json.RawMessage(fmt.Sprintf(`{"token":"T:%s"}`, s.users[userID].Email)), nil
}

func (s *fakeStore) Login(_ context.Context, cred webauthn.Credential) (json.RawMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c := s.creds[string(cred.ID)]
	c.cred = cred
	s.creds[string(cred.ID)] = c
	if s.inactive[c.owner] {
		return nil, nil
	}
	return json.RawMessage(fmt.Sprintf(`{"token":"T:%s"}`, s.users[c.owner].Email)), nil
}

func (s *fakeStore) Ping(context.Context) error { return nil }

// ---- helpers --------------------------------------------------------------------------------

func newServer(t *testing.T, store passkeyd.Store) *httptest.Server {
	t.Helper()
	srv, err := passkeyd.NewServer(passkeyd.Config{
		RPID: "mayulienterprises.com", RPName: "Party Plot", Origins: []string{origin}, JWTKey: jwtKey,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return ts
}

type reply struct {
	status int
	body   map[string]any
}

func post(t *testing.T, url string, body any, bearer string) reply {
	t.Helper()
	var buf []byte
	switch b := body.(type) {
	case string:
		buf = []byte(b)
	default:
		buf, _ = json.Marshal(b)
	}
	req, _ := http.NewRequest(http.MethodPost, url, bytes.NewReader(buf))
	req.Header.Set("Content-Type", "application/json")
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	out := reply{status: res.StatusCode, body: map[string]any{}}
	_ = json.NewDecoder(res.Body).Decode(&out.body)
	return out
}

func optionsJSON(t *testing.T, r reply) string {
	t.Helper()
	b, err := json.Marshal(r.body["options"])
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// register runs both halves of passkey creation with a virtual authenticator.
func register(t *testing.T, ts *httptest.Server, a *vw.Authenticator, c vw.Credential, party vw.RelyingParty, begin map[string]string, bearer string) reply {
	t.Helper()
	b := post(t, ts.URL+"/register/begin", begin, bearer)
	if b.status != http.StatusOK {
		return b
	}
	opts, err := vw.ParseAttestationOptions(optionsJSON(t, b))
	if err != nil {
		t.Fatalf("parse attestation options: %v", err)
	}
	resp := vw.CreateAttestationResponse(party, *a, c, *opts)
	a.AddCredential(c)
	return post(t, ts.URL+"/register/finish?session="+b.body["session"].(string), resp, "")
}

// signIn runs both halves of a passkey sign-in, the authenticator choosing the credential itself.
func signIn(t *testing.T, ts *httptest.Server, a vw.Authenticator, c vw.Credential, userHandle [16]byte) reply {
	t.Helper()
	b := post(t, ts.URL+"/login/begin", map[string]string{}, "")
	if b.status != http.StatusOK {
		t.Fatalf("login begin: %d %v", b.status, b.body)
	}
	opts, err := vw.ParseAssertionOptions(optionsJSON(t, b))
	if err != nil {
		t.Fatalf("parse assertion options: %v", err)
	}
	a.Options.UserHandle = userHandle[:]
	resp := vw.CreateAssertionResponse(rp, a, c, *opts)
	return post(t, ts.URL+"/login/finish?session="+b.body["session"].(string), resp, "")
}

func signed(key []byte, claims map[string]any) string {
	enc := base64.RawURLEncoding
	h := enc.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	p, _ := json.Marshal(claims)
	seg := h + "." + enc.EncodeToString(p)
	m := hmac.New(sha256.New, key)
	m.Write([]byte(seg))
	return seg + "." + enc.EncodeToString(m.Sum(nil))
}

func ours(email string, exp time.Time) map[string]any {
	return map[string]any{"iss": "partyplot", "email": email, "role": "partyplot_editor", "exp": exp.Unix()}
}

// ---- ceremonies -----------------------------------------------------------------------------

func TestInviteCreatesPasskeyThenItSignsIn(t *testing.T) {
	store := newStore()
	ts := newServer(t, store)
	a := vw.NewAuthenticator()
	c := vw.NewCredential(vw.KeyTypeEC2)

	r := register(t, ts, &a, c, rp, map[string]string{"invite": "invite-ann"}, "")
	if r.status != http.StatusOK || r.body["token"] != "T:ann@example.org" {
		t.Fatalf("register: %d %v", r.status, r.body)
	}
	if len(store.creds) != 1 {
		t.Fatalf("stored passkeys: %d", len(store.creds))
	}

	r = signIn(t, ts, a, c, annID)
	if r.status != http.StatusOK || r.body["token"] != "T:ann@example.org" {
		t.Fatalf("sign in: %d %v", r.status, r.body)
	}
}

func TestInviteWorksOnce(t *testing.T) {
	ts := newServer(t, newStore())
	a := vw.NewAuthenticator()
	if r := register(t, ts, &a, vw.NewCredential(vw.KeyTypeEC2), rp, map[string]string{"invite": "invite-ann"}, ""); r.status != http.StatusOK {
		t.Fatalf("first use: %d %v", r.status, r.body)
	}
	r := post(t, ts.URL+"/register/begin", map[string]string{"invite": "invite-ann"}, "")
	if r.status != http.StatusForbidden || !strings.Contains(r.body["message"].(string), "expired or was already used") {
		t.Fatalf("second use: %d %v", r.status, r.body)
	}
}

func TestUnknownInviteIsRefused(t *testing.T) {
	ts := newServer(t, newStore())
	if r := post(t, ts.URL+"/register/begin", map[string]string{"invite": "made-up"}, ""); r.status != http.StatusForbidden {
		t.Fatalf("got %d %v", r.status, r.body)
	}
}

func TestRegisterNeedsInviteOrSignedInSession(t *testing.T) {
	ts := newServer(t, newStore())
	if r := post(t, ts.URL+"/register/begin", map[string]string{}, ""); r.status != http.StatusUnauthorized {
		t.Fatalf("got %d %v", r.status, r.body)
	}
}

func TestSignedInUserAddsPasskey(t *testing.T) {
	store := newStore()
	ts := newServer(t, store)
	a := vw.NewAuthenticator()
	c := vw.NewCredential(vw.KeyTypeEC2)
	r := register(t, ts, &a, c, rp, map[string]string{}, signed(jwtKey, ours("ed@example.org", time.Now().Add(time.Hour))))
	if r.status != http.StatusOK || r.body["token"] != "T:ed@example.org" {
		t.Fatalf("got %d %v", r.status, r.body)
	}
	if r := signIn(t, ts, a, c, edID); r.status != http.StatusOK {
		t.Fatalf("sign in with the new passkey: %d %v", r.status, r.body)
	}
}

func TestBadSessionTokensAreRefused(t *testing.T) {
	ts := newServer(t, newStore())
	for name, tok := range map[string]string{
		"expired":     signed(jwtKey, ours("ed@example.org", time.Now().Add(-time.Minute))),
		"forged":      signed([]byte("other-key"), ours("ed@example.org", time.Now().Add(time.Hour))),
		"google":      signed(jwtKey, map[string]any{"iss": "https://accounts.google.com", "email": "ed@example.org", "exp": time.Now().Add(time.Hour).Unix()}),
		"not a token": "abc",
	} {
		if r := post(t, ts.URL+"/register/begin", map[string]string{}, tok); r.status != http.StatusUnauthorized {
			t.Errorf("%s: got %d %v", name, r.status, r.body)
		}
	}
}

func TestPasskeyFromAnotherSiteIsRefused(t *testing.T) {
	ts := newServer(t, newStore())
	a := vw.NewAuthenticator()
	evil := vw.RelyingParty{ID: "mayulienterprises.com", Name: "Party Plot", Origin: "https://evil.example"}
	r := register(t, ts, &a, vw.NewCredential(vw.KeyTypeEC2), evil, map[string]string{"invite": "invite-ann"}, "")
	if r.status != http.StatusBadRequest {
		t.Fatalf("got %d %v", r.status, r.body)
	}
}

func TestUnknownPasskeyIsRefused(t *testing.T) {
	ts := newServer(t, newStore())
	a := vw.NewAuthenticator()
	c := vw.NewCredential(vw.KeyTypeEC2)
	a.AddCredential(c)
	if r := signIn(t, ts, a, c, annID); r.status != http.StatusUnauthorized {
		t.Fatalf("got %d %v", r.status, r.body)
	}
}

func TestSignInRequiresFingerprintFaceOrPIN(t *testing.T) {
	ts := newServer(t, newStore())
	a := vw.NewAuthenticator()
	c := vw.NewCredential(vw.KeyTypeEC2)
	if r := register(t, ts, &a, c, rp, map[string]string{"invite": "invite-ann"}, ""); r.status != http.StatusOK {
		t.Fatalf("register: %d %v", r.status, r.body)
	}
	a.Options.UserNotVerified = true
	if r := signIn(t, ts, a, c, annID); r.status != http.StatusUnauthorized {
		t.Fatalf("got %d %v", r.status, r.body)
	}
}

func TestPasskeyCantClaimAnotherPerson(t *testing.T) {
	ts := newServer(t, newStore())
	a := vw.NewAuthenticator()
	c := vw.NewCredential(vw.KeyTypeEC2)
	if r := register(t, ts, &a, c, rp, map[string]string{"invite": "invite-ann"}, ""); r.status != http.StatusOK {
		t.Fatalf("register: %d %v", r.status, r.body)
	}
	if r := signIn(t, ts, a, c, edID); r.status != http.StatusUnauthorized {
		t.Fatalf("got %d %v", r.status, r.body)
	}
}

func TestDeactivatedAccountCantSignIn(t *testing.T) {
	store := newStore()
	ts := newServer(t, store)
	a := vw.NewAuthenticator()
	c := vw.NewCredential(vw.KeyTypeEC2)
	if r := register(t, ts, &a, c, rp, map[string]string{"invite": "invite-ann"}, ""); r.status != http.StatusOK {
		t.Fatalf("register: %d %v", r.status, r.body)
	}
	store.inactive[annID] = true
	if r := signIn(t, ts, a, c, annID); r.status == http.StatusOK {
		t.Fatalf("got %d %v", r.status, r.body)
	}
}

func TestCeremonySessionIsSingleUse(t *testing.T) {
	ts := newServer(t, newStore())
	a := vw.NewAuthenticator()
	c := vw.NewCredential(vw.KeyTypeEC2)
	b := post(t, ts.URL+"/register/begin", map[string]string{"invite": "invite-ann"}, "")
	opts, _ := vw.ParseAttestationOptions(optionsJSON(t, b))
	resp := vw.CreateAttestationResponse(rp, a, c, *opts)
	url := ts.URL + "/register/finish?session=" + b.body["session"].(string)
	if r := post(t, url, resp, ""); r.status != http.StatusOK {
		t.Fatalf("first finish: %d %v", r.status, r.body)
	}
	if r := post(t, url, resp, ""); r.status != http.StatusBadRequest {
		t.Fatalf("replayed finish: %d %v", r.status, r.body)
	}
}

func TestOversizedRequestIsRefused(t *testing.T) {
	ts := newServer(t, newStore())
	big := `{"invite":"` + strings.Repeat("a", 100_000) + `"}`
	if r := post(t, ts.URL+"/register/begin", big, ""); r.status == http.StatusOK {
		t.Fatalf("got %d", r.status)
	}
}

func TestHealth(t *testing.T) {
	ts := newServer(t, newStore())
	res, err := http.Get(ts.URL + "/health")
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("health: %v %v", err, res)
	}
}

// ---- settings ---------------------------------------------------------------------------------

func TestSettingsFromEnv(t *testing.T) {
	env := map[string]string{
		"PASSKEY_RP_ID": "mayulienterprises.com", "PASSKEY_RP_NAME": "Party Plot",
		"PASSKEY_ORIGINS":       "https://studio.mayulienterprises.com, https://other.mayulienterprises.com",
		"PASSKEY_DB":            "host=/var/run/postgresql dbname=partyplot user=partyplot_passkey",
		"CREDENTIALS_DIRECTORY": "/creds",
	}
	read := func(p string) ([]byte, error) {
		if p == "/creds/jwt-hs256.key" {
			return []byte("secret\n"), nil
		}
		return nil, errors.New("no such file")
	}
	s, err := passkeyd.SettingsFromEnv(func(k string) string { return env[k] }, read)
	if err != nil {
		t.Fatal(err)
	}
	if s.Listen != "127.0.0.1:3004" || len(s.Origins) != 2 || s.Origins[1] != "https://other.mayulienterprises.com" || string(s.JWTKey) != "secret" {
		t.Fatalf("settings: %+v", s)
	}
	delete(env, "PASSKEY_RP_ID")
	if _, err := passkeyd.SettingsFromEnv(func(k string) string { return env[k] }, read); err == nil {
		t.Fatal("missing PASSKEY_RP_ID accepted")
	}
}

// ---- the reply shape the admin's passkey code relies on (admin/src/lib/passkey.ts) ----------

func TestBeginRepliesCarryBrowserOptionsDirectly(t *testing.T) {
	ts := newServer(t, newStore())

	login := post(t, ts.URL+"/login/begin", map[string]string{}, "")
	opts, _ := login.body["options"].(map[string]any)
	if login.body["session"] == "" || opts["challenge"] == nil || opts["rpId"] != "mayulienterprises.com" || opts["userVerification"] != "required" {
		t.Fatalf("login options: %v", login.body)
	}

	reg := post(t, ts.URL+"/register/begin", map[string]string{"invite": "invite-ann"}, "")
	opts, _ = reg.body["options"].(map[string]any)
	sel, _ := opts["authenticatorSelection"].(map[string]any)
	rpOpt, _ := opts["rp"].(map[string]any)
	if opts["challenge"] == nil || rpOpt["id"] != "mayulienterprises.com" || sel["residentKey"] != "required" || sel["userVerification"] != "required" {
		t.Fatalf("registration options: %v", reg.body)
	}
}
