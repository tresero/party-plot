package passkeyd

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

// PGStore is the production Store: SECURITY DEFINER functions in the partyplot database
// (db/migrations/002-sign-in.sql), called as role "partyplot_passkey", which has no table access.
// Those functions are tested in db/tests/002-sign-in.sql.
type PGStore struct{ DB *pgxpool.Pool }

func pgUUID(b [16]byte) pgtype.UUID { return pgtype.UUID{Bytes: b, Valid: true} }

func notFound(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

func (s PGStore) user(ctx context.Context, fn string, arg any) (*User, error) {
	var id pgtype.UUID
	u := &User{}
	err := s.DB.QueryRow(ctx, "SELECT id, email, name FROM auth_private."+fn+"($1)", arg).Scan(&id, &u.Email, &u.Name)
	if err != nil {
		return nil, notFound(err)
	}
	u.ID = id.Bytes
	rows, err := s.DB.Query(ctx, "SELECT auth_private.pk_credentials($1)", pgUUID(u.ID))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		var c webauthn.Credential
		if err := json.Unmarshal(raw, &c); err != nil {
			return nil, err
		}
		u.Credentials = append(u.Credentials, c)
	}
	return u, rows.Err()
}

func (s PGStore) UserByInvite(ctx context.Context, token string) (*User, error) {
	return s.user(ctx, "pk_user_by_invite", token)
}

func (s PGStore) UserByEmail(ctx context.Context, email string) (*User, error) {
	return s.user(ctx, "pk_user_by_email", email)
}

func (s PGStore) UserByID(ctx context.Context, id [16]byte) (*User, error) {
	return s.user(ctx, "pk_user_by_id", pgUUID(id))
}

func (s PGStore) Credential(ctx context.Context, credID []byte) ([16]byte, webauthn.Credential, error) {
	var owner pgtype.UUID
	var raw []byte
	var c webauthn.Credential
	if err := s.DB.QueryRow(ctx, "SELECT user_id, credential FROM auth_private.pk_credential($1)", credID).
		Scan(&owner, &raw); err != nil {
		return [16]byte{}, c, notFound(err)
	}
	if err := json.Unmarshal(raw, &c); err != nil {
		return [16]byte{}, c, err
	}
	return owner.Bytes, c, nil
}

func (s PGStore) AddPasskey(ctx context.Context, userID [16]byte, cred webauthn.Credential, invite *string) (json.RawMessage, error) {
	raw, err := json.Marshal(cred)
	if err != nil {
		return nil, err
	}
	var out []byte
	err = s.DB.QueryRow(ctx, "SELECT auth_private.pk_add($1, $2, $3, $4)::text", pgUUID(userID), cred.ID, raw, invite).Scan(&out)
	return out, err
}

func (s PGStore) Login(ctx context.Context, cred webauthn.Credential) (json.RawMessage, error) {
	raw, err := json.Marshal(cred)
	if err != nil {
		return nil, err
	}
	var out *string
	if err := s.DB.QueryRow(ctx, "SELECT auth_private.pk_login($1, $2)::text", cred.ID, raw).Scan(&out); err != nil {
		return nil, err
	}
	if out == nil {
		return nil, nil
	}
	return json.RawMessage(*out), nil
}

func (s PGStore) Ping(ctx context.Context) error { return s.DB.Ping(ctx) }
