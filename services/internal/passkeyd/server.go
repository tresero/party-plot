// Package passkeyd is passkey (WebAuthn) sign-in for Party Plot (copied from the UWPIAA site's).
//
// Caddy sends https://studio.mayulienterprises.com/passkey/* to this service. It checks passkeys with go-webauthn;
// the Store (PGStore in production) saves them and hands out the site's own 8-hour token.
//
//	POST /register/begin   {"invite": "<token>"}  or  Authorization: Bearer <our token>
//	POST /register/finish?session=<id>   body: the browser's registration response
//	POST /login/begin
//	POST /login/finish?session=<id>      body: the browser's authentication response
//	GET  /health
package passkeyd

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"

	"partyplot/services/internal/token"
)

const (
	maxBody     = 64 << 10
	sessionTTL  = 5 * time.Minute
	maxSessions = 2000
)

// ErrNotFound: no such (active) user, invite or passkey.
var ErrNotFound = errors.New("not found")

// Config is what the WebAuthn checks need.
type Config struct {
	RPID    string   // passkeys are tied to this domain (mayulienterprises.com, so a later hostname keeps them)
	RPName  string   // shown by the browser
	Origins []string // pages allowed to use them
	JWTKey  []byte   // HS256 key of the site's own tokens (for "add a passkey" while signed in)
}

// User is an active account with its passkeys.
type User struct {
	ID          [16]byte
	Email       string
	Name        string
	Credentials []webauthn.Credential
}

func (u *User) WebAuthnID() []byte                         { return u.ID[:] }
func (u *User) WebAuthnName() string                       { return u.Email }
func (u *User) WebAuthnCredentials() []webauthn.Credential { return u.Credentials }
func (u *User) WebAuthnDisplayName() string {
	if u.Name != "" {
		return u.Name
	}
	return u.Email
}

// Store keeps users, invites and passkeys. Its sign-in methods return the token reply as JSON.
type Store interface {
	UserByInvite(ctx context.Context, token string) (*User, error)
	UserByEmail(ctx context.Context, email string) (*User, error)
	UserByID(ctx context.Context, id [16]byte) (*User, error)
	Credential(ctx context.Context, credID []byte) (owner [16]byte, cred webauthn.Credential, err error)
	// AddPasskey saves a new passkey; with an invite, the invite must belong to the user and is used up.
	AddPasskey(ctx context.Context, userID [16]byte, cred webauthn.Credential, invite *string) (json.RawMessage, error)
	// Login saves the passkey's updated record; it returns nil if the account isn't active.
	Login(ctx context.Context, cred webauthn.Credential) (json.RawMessage, error)
	Ping(ctx context.Context) error
}

// ---- ceremony sessions (in memory, 5 minutes, single use) -----------------------------------

type ceremony struct {
	data    webauthn.SessionData
	userID  [16]byte
	invite  string
	expires time.Time
}

type sessions struct {
	mu sync.Mutex
	m  map[string]ceremony
}

func (s *sessions) put(c ceremony) (string, error) {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	id := base64.RawURLEncoding.EncodeToString(b)
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	for k, v := range s.m {
		if now.After(v.expires) {
			delete(s.m, k)
		}
	}
	if len(s.m) >= maxSessions {
		return "", errors.New("too many sign-ins in progress")
	}
	c.expires = now.Add(sessionTTL)
	s.m[id] = c
	return id, nil
}

func (s *sessions) take(id string) (ceremony, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.m[id]
	delete(s.m, id)
	if !ok || time.Now().After(c.expires) {
		return ceremony{}, false
	}
	return c, true
}

// ---- HTTP -----------------------------------------------------------------------------------

type Server struct {
	cfg   Config
	wa    *webauthn.WebAuthn
	store Store
	sess  *sessions
}

func NewServer(cfg Config, store Store) (*Server, error) {
	if len(cfg.JWTKey) == 0 {
		return nil, errors.New("JWT key is empty")
	}
	wa, err := webauthn.New(&webauthn.Config{RPID: cfg.RPID, RPDisplayName: cfg.RPName, RPOrigins: cfg.Origins})
	if err != nil {
		return nil, err
	}
	return &Server{cfg: cfg, wa: wa, store: store, sess: &sessions{m: map[string]ceremony{}}}, nil
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeRaw(w http.ResponseWriter, raw json.RawMessage) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(raw)
}

func fail(w http.ResponseWriter, status int, msg string, err error) {
	if err != nil {
		log.Printf("%d %s: %v", status, msg, err)
	}
	writeJSON(w, status, map[string]string{"message": msg})
}

func (s *Server) registerBegin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Invite string `json:"invite"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil && !errors.Is(err, errEOF) {
		fail(w, http.StatusBadRequest, "Bad request", err)
		return
	}
	ctx := r.Context()

	var (
		u   *User
		err error
	)
	switch {
	case body.Invite != "":
		u, err = s.store.UserByInvite(ctx, body.Invite)
		if errors.Is(err, ErrNotFound) {
			fail(w, http.StatusForbidden, "This invite link has expired or was already used. Ask for a new one.", nil)
			return
		}
	case strings.HasPrefix(r.Header.Get("Authorization"), "Bearer "):
		claims, ok := token.Bearer(s.cfg.JWTKey, r.Header.Get("Authorization"), time.Now())
		if !ok {
			fail(w, http.StatusUnauthorized, "Please sign in again", nil)
			return
		}
		u, err = s.store.UserByEmail(ctx, claims.Email)
		if errors.Is(err, ErrNotFound) {
			fail(w, http.StatusForbidden, "This account is not active", nil)
			return
		}
	default:
		fail(w, http.StatusUnauthorized, "An invite link or a signed-in session is needed", nil)
		return
	}
	if err != nil {
		fail(w, http.StatusInternalServerError, "Could not start passkey setup", err)
		return
	}

	creation, data, err := s.wa.BeginRegistration(u,
		webauthn.WithAuthenticatorSelection(protocol.AuthenticatorSelection{
			ResidentKey:      protocol.ResidentKeyRequirementRequired,
			UserVerification: protocol.VerificationRequired,
		}),
		webauthn.WithResidentKeyRequirement(protocol.ResidentKeyRequirementRequired),
		webauthn.WithExclusions(webauthn.Credentials(u.Credentials).CredentialDescriptors()),
	)
	if err != nil {
		fail(w, http.StatusInternalServerError, "Could not start passkey setup", err)
		return
	}
	id, err := s.sess.put(ceremony{data: *data, userID: u.ID, invite: body.Invite})
	if err != nil {
		fail(w, http.StatusServiceUnavailable, "Busy, try again in a minute", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": id, "options": creation.Response})
}

func (s *Server) registerFinish(w http.ResponseWriter, r *http.Request) {
	c, ok := s.sess.take(r.URL.Query().Get("session"))
	if !ok {
		fail(w, http.StatusBadRequest, "Passkey setup timed out, please start again", nil)
		return
	}
	ctx := r.Context()
	u, err := s.store.UserByID(ctx, c.userID)
	if err != nil {
		fail(w, http.StatusForbidden, "This account is not active", err)
		return
	}
	cred, err := s.wa.FinishRegistration(u, c.data, r)
	if err != nil {
		fail(w, http.StatusBadRequest, "The passkey could not be verified", err)
		return
	}
	var invite *string
	if c.invite != "" {
		invite = &c.invite
	}
	result, err := s.store.AddPasskey(ctx, u.ID, *cred, invite)
	if err != nil {
		fail(w, http.StatusBadRequest, "Could not save the passkey (the invite may have been used already)", err)
		return
	}
	writeRaw(w, result)
}

func (s *Server) loginBegin(w http.ResponseWriter, _ *http.Request) {
	assertion, data, err := s.wa.BeginDiscoverableLogin(webauthn.WithUserVerification(protocol.VerificationRequired))
	if err != nil {
		fail(w, http.StatusInternalServerError, "Could not start passkey sign-in", err)
		return
	}
	id, err := s.sess.put(ceremony{data: *data})
	if err != nil {
		fail(w, http.StatusServiceUnavailable, "Busy, try again in a minute", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": id, "options": assertion.Response})
}

func (s *Server) loginFinish(w http.ResponseWriter, r *http.Request) {
	c, ok := s.sess.take(r.URL.Query().Get("session"))
	if !ok {
		fail(w, http.StatusBadRequest, "Sign-in timed out, please try again", nil)
		return
	}
	ctx := r.Context()
	handler := func(rawID, userHandle []byte) (webauthn.User, error) {
		owner, _, err := s.store.Credential(ctx, rawID)
		if err != nil {
			return nil, err
		}
		if len(userHandle) != 16 || [16]byte(userHandle) != owner {
			return nil, errors.New("passkey does not belong to this user")
		}
		return s.store.UserByID(ctx, owner)
	}
	_, cred, err := s.wa.FinishPasskeyLogin(handler, c.data, r)
	if err != nil {
		fail(w, http.StatusUnauthorized, "This passkey is not recognized", err)
		return
	}
	result, err := s.store.Login(ctx, *cred)
	if err != nil {
		fail(w, http.StatusInternalServerError, "Sign-in failed", err)
		return
	}
	if result == nil {
		fail(w, http.StatusForbidden, "This account is not active", nil)
		return
	}
	writeRaw(w, result)
}

// Handler serves the routes, with a 64 KiB limit on request bodies.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /register/begin", s.registerBegin)
	mux.HandleFunc("POST /register/finish", s.registerFinish)
	mux.HandleFunc("POST /login/begin", s.loginBegin)
	mux.HandleFunc("POST /login/finish", s.loginFinish)
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		if err := s.store.Ping(r.Context()); err != nil {
			fail(w, http.StatusServiceUnavailable, "database unavailable", err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, maxBody)
		mux.ServeHTTP(w, r)
	})
}
