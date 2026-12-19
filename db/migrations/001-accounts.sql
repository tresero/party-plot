-- Accounts: the people who can sign in, their passkeys and their invite links. Passkeys only, no passwords.
-- An account is a person, not a place: which workspaces they work in, and with what role, is in plot.member
-- (002-workspaces.sql). platform_admin marks the people who run this server (workspaces and accounts, never the
-- content of a workspace they are not a member of).
-- The token-signing key's only copy is the file /etc/partyplot/jwt.key (setting jwt_key_file). PostgREST and passkeyd
-- get it from systemd; the database reads it when it signs a token (003-sign-in.sql).

BEGIN;

-- Reading a server file needs pg_read_server_files: a no-login role holds it and owns only auth_private.jwt_key().
GRANT pg_read_server_files TO partyplot_key_reader;
GRANT EXECUTE ON FUNCTION pg_catalog.pg_read_file(text) TO partyplot_key_reader;
GRANT USAGE ON SCHEMA auth_private TO partyplot_key_reader;

SET ROLE partyplot_owner;

CREATE TABLE auth_private.settings (
  key   text PRIMARY KEY,
  value text NOT NULL
);
INSERT INTO auth_private.settings VALUES
  ('jwt_key_file', '/etc/partyplot/jwt.key'),
  ('site_url', 'https://studio.mayulienterprises.com');
GRANT SELECT (key, value) ON auth_private.settings TO partyplot_key_reader;

CREATE TABLE auth_private.users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          text NOT NULL
                 CONSTRAINT users_email_unique UNIQUE
                 CONSTRAINT users_email_clean CHECK (email = lower(btrim(email)) AND email LIKE '%_@_%'),
  name           text NOT NULL DEFAULT '',
  platform_admin boolean NOT NULL DEFAULT false,
  active         boolean NOT NULL DEFAULT true,
  last_login     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE auth_private.users IS
  'Sign-in accounts. active: false signs the person out everywhere. platform_admin: runs this server.';

CREATE TABLE auth_private.passkeys (
  credential_id bytea PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES auth_private.users ON DELETE CASCADE,
  credential    jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used     timestamptz
);
CREATE INDEX ON auth_private.passkeys (user_id);
COMMENT ON COLUMN auth_private.passkeys.credential IS 'go-webauthn Credential: public key, flags, sign count.';

CREATE TABLE auth_private.passkey_invites (
  token_hash bytea PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES auth_private.users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN auth_private.passkey_invites.token_hash IS 'sha256 of the token in the invite link.';

-- There is always an active platform admin, so nobody can lock everyone out of the server. Only a change that turns
-- off, demotes or removes an active platform admin is checked (adding accounts never is).
CREATE FUNCTION auth_private.keep_a_platform_admin() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF EXISTS (SELECT FROM old_rows WHERE platform_admin AND active)
     AND NOT EXISTS (SELECT FROM auth_private.users WHERE platform_admin AND active) THEN
    RAISE EXCEPTION 'There must always be an active platform admin' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER keep_a_platform_admin_update AFTER UPDATE ON auth_private.users
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION auth_private.keep_a_platform_admin();
CREATE TRIGGER keep_a_platform_admin_delete AFTER DELETE ON auth_private.users
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION auth_private.keep_a_platform_admin();

CREATE FUNCTION auth_private.b64url(b bytea) RETURNS text
LANGUAGE sql IMMUTABLE STRICT
SET search_path = pg_catalog
AS $$ SELECT translate(encode(b, 'base64'), E'+/=\n', '-_') $$;

CREATE FUNCTION auth_private.jwt_key() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  path text := (SELECT value FROM auth_private.settings WHERE key = 'jwt_key_file');
  key  text;
BEGIN
  key := btrim(pg_read_file(path), E' \t\r\n');
  IF key IS NULL OR key = '' THEN
    RAISE EXCEPTION 'JWT key file % is empty', path;
  END IF;
  RETURN key;
END $$;
COMMENT ON FUNCTION auth_private.jwt_key() IS
  'The token-signing key, read from the file in setting jwt_key_file. Owned by partyplot_key_reader (SECURITY DEFINER: '
  'reading a server file needs pg_read_server_files); only partyplot_owner may call it.';

-- Who is asking: the account in the signed-in token (sub). NULL without a token.
CREATE FUNCTION plot.current_person() RETURNS uuid
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT (c ->> 'sub')::uuid FROM (SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb AS c) s
   WHERE c ->> 'iss' = 'partyplot'
$$;

-- The signed-in account, if it is still active.
CREATE FUNCTION auth_private.me() RETURNS auth_private.users
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$ SELECT u.* FROM auth_private.users u WHERE u.id = plot.current_person() AND u.active $$;

CREATE FUNCTION plot.is_platform_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$ SELECT coalesce((auth_private.me()).platform_admin, false) $$;
COMMENT ON FUNCTION plot.is_platform_admin() IS
  'Whether the signed-in account runs this server. SECURITY DEFINER: reads the accounts.';

-- The account for an email address, added if new. An existing account keeps its name unless it has none.
CREATE FUNCTION auth_private.account(email text, name text) RETURNS uuid
LANGUAGE sql
SET search_path = pg_catalog
AS $$
  INSERT INTO auth_private.users (email, name) VALUES (lower(btrim($1)), btrim(coalesce($2, '')))
  ON CONFLICT (email) DO UPDATE
    SET name = CASE WHEN auth_private.users.name = '' THEN excluded.name ELSE auth_private.users.name END
  RETURNING id
$$;

CREATE FUNCTION auth_private.invite(user_id uuid, created_by text) RETURNS json
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  token   text := auth_private.b64url(gen_random_bytes(32));
  expires timestamptz := now() + interval '24 hours';
  base    text := (SELECT value FROM auth_private.settings WHERE key = 'site_url');
BEGIN
  IF NOT EXISTS (SELECT FROM auth_private.users u WHERE u.id = invite.user_id AND u.active) THEN
    RAISE EXCEPTION 'No active account with that id' USING ERRCODE = 'no_data_found';
  END IF;
  -- One open invite per account: a new link replaces the old one.
  DELETE FROM auth_private.passkey_invites i WHERE i.user_id = invite.user_id AND i.used_at IS NULL;
  INSERT INTO auth_private.passkey_invites (token_hash, user_id, expires_at, created_by)
  VALUES (sha256(convert_to(token, 'UTF8')), invite.user_id, expires, invite.created_by);
  RETURN json_build_object('url', base || '/#/passkey-invite?token=' || token, 'expires_at', expires);
END $$;
COMMENT ON FUNCTION auth_private.invite(uuid, text) IS
  'A one-time passkey link, good for 24 hours: the person opens it and makes a passkey, which signs them in.';

-- Whether an account has never made a passkey: its invite can be resent by whoever invited it. Once someone has a
-- passkey, only a platform admin can give them a new link (a lost device), because the link signs in as them in
-- every workspace they belong to.
CREATE FUNCTION auth_private.has_no_passkey(user_id uuid) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$ SELECT NOT EXISTS (SELECT FROM auth_private.passkeys p WHERE p.user_id = $1) $$;

RESET ROLE;

ALTER FUNCTION auth_private.jwt_key() OWNER TO partyplot_key_reader;
REVOKE EXECUTE ON FUNCTION auth_private.jwt_key() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_private.jwt_key() TO partyplot_owner;
GRANT EXECUTE ON FUNCTION plot.current_person(), plot.is_platform_admin() TO partyplot_member, partyplot_worker;

COMMIT;
