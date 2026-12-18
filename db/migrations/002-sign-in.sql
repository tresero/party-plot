-- Sign-in: passkeys only, adapted from books-admin.
-- The Go service passkeyd (services/) checks a passkey and logs in as partyplot_passkey (peer auth, no password), which may
-- only call the pk_* functions below. They return the app's own 8-hour HS256 token:
--   iss partyplot, sub (user id), role partyplot_editor or partyplot_superadmin, email, name, workspace_id, workspace.
-- PostgREST checks the token with the same key and switches to its role; row security reads workspace_id.
-- The key's only copy is the file /etc/partyplot/jwt.key (setting jwt_key_file). PostgREST and passkeyd get it from
-- systemd; the database reads it here when it signs a token.
-- First account and invite, from psql: deploy/README.md.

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
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email      text NOT NULL
             CONSTRAINT users_email_unique UNIQUE
             CONSTRAINT users_email_clean CHECK (email = lower(btrim(email)) AND email LIKE '%_@_%'),
  name       text NOT NULL DEFAULT '',
  role       text NOT NULL CONSTRAINT users_role_known CHECK (role IN ('editor', 'superadmin')),
  workspace_id bigint REFERENCES plot.workspace ON DELETE RESTRICT,
  active     boolean NOT NULL DEFAULT true,
  last_login timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_editor_has_workspace CHECK (role = 'superadmin' OR workspace_id IS NOT NULL)
);
COMMENT ON TABLE auth_private.users IS
  'Sign-in accounts. workspace_id: an editor''s workspace, which they never leave; for the superadmin, the workspace '
  'they are working in now (api.switch_workspace).';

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

-- There is always an active superadmin, so nobody can lock everyone out from the Users screen. Only a change that
-- turns off, demotes or removes an active superadmin is checked (adding accounts never is).
CREATE FUNCTION auth_private.keep_a_superadmin() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF EXISTS (SELECT FROM old_rows WHERE role = 'superadmin' AND active)
     AND NOT EXISTS (SELECT FROM auth_private.users WHERE role = 'superadmin' AND active) THEN
    RAISE EXCEPTION 'There must always be an active superadmin' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER keep_a_superadmin_update AFTER UPDATE ON auth_private.users
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION auth_private.keep_a_superadmin();
CREATE TRIGGER keep_a_superadmin_delete AFTER DELETE ON auth_private.users
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION auth_private.keep_a_superadmin();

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

CREATE FUNCTION auth_private.token_for(u auth_private.users) RETURNS text
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  cid    bigint := u.workspace_id;
  claims jsonb;
  seg    text;
BEGIN
  IF cid IS NULL AND u.role = 'superadmin' THEN
    SELECT min(c.id) INTO cid FROM plot.workspace c;
  END IF;
  claims := jsonb_build_object(
    'iss', 'partyplot', 'sub', u.id, 'role', 'partyplot_' || u.role, 'email', u.email, 'name', u.name,
    'workspace_id', cid, 'workspace', (SELECT c.name FROM plot.workspace c WHERE c.id = cid),
    'iat', extract(epoch FROM now())::bigint,
    'exp', extract(epoch FROM now() + interval '8 hours')::bigint);
  seg := auth_private.b64url(convert_to('{"alg":"HS256","typ":"JWT"}', 'UTF8'))
         || '.' || auth_private.b64url(convert_to(claims::text, 'UTF8'));
  RETURN seg || '.' || auth_private.b64url(
    hmac(convert_to(seg, 'UTF8'), convert_to(auth_private.jwt_key(), 'UTF8'), 'sha256'));
END $$;
COMMENT ON FUNCTION auth_private.token_for(auth_private.users) IS
  'The app''s 8-hour token for an account, in its workspace (the superadmin''s first workspace if none is chosen yet).';

-- The signed-in account, from the token. NULL if it is gone or turned off.
CREATE FUNCTION auth_private.me() RETURNS auth_private.users
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT u.* FROM auth_private.users u,
         (SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb AS c) s
   WHERE s.c ->> 'iss' = 'partyplot' AND u.id = (s.c ->> 'sub')::uuid AND u.active
$$;

-- For passkeyd -----------------------------------------------------------------------------------

CREATE FUNCTION auth_private.pk_user_by_invite(token text)
RETURNS TABLE (id uuid, email text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT u.id, u.email, u.name
    FROM auth_private.passkey_invites i JOIN auth_private.users u ON u.id = i.user_id
   WHERE i.token_hash = sha256(convert_to(token, 'UTF8'))
     AND i.used_at IS NULL AND i.expires_at > now() AND u.active
$$;

CREATE FUNCTION auth_private.pk_user_by_email(email text)
RETURNS TABLE (id uuid, email text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$ SELECT u.id, u.email, u.name FROM auth_private.users u WHERE u.email = lower($1) AND u.active $$;

CREATE FUNCTION auth_private.pk_user_by_id(user_id uuid)
RETURNS TABLE (id uuid, email text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$ SELECT u.id, u.email, u.name FROM auth_private.users u WHERE u.id = $1 AND u.active $$;

CREATE FUNCTION auth_private.pk_credentials(user_id uuid) RETURNS SETOF jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$ SELECT p.credential FROM auth_private.passkeys p WHERE p.user_id = $1 $$;

CREATE FUNCTION auth_private.pk_add(user_id uuid, credential_id bytea, credential jsonb, invite_token text)
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  u auth_private.users;
BEGIN
  IF invite_token IS NOT NULL THEN
    UPDATE auth_private.passkey_invites i SET used_at = now()
     WHERE i.token_hash = sha256(convert_to(invite_token, 'UTF8')) AND i.user_id = pk_add.user_id
       AND i.used_at IS NULL AND i.expires_at > now();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'invite is not valid';
    END IF;
  END IF;
  SELECT * INTO u FROM auth_private.users x WHERE x.id = pk_add.user_id AND x.active;
  IF u.id IS NULL THEN
    RAISE EXCEPTION 'user is not active';
  END IF;
  INSERT INTO auth_private.passkeys (credential_id, user_id, credential)
  VALUES (pk_add.credential_id, pk_add.user_id, pk_add.credential);
  UPDATE auth_private.users x SET last_login = now() WHERE x.id = u.id;
  RETURN json_build_object('token', auth_private.token_for(u));
END $$;
COMMENT ON FUNCTION auth_private.pk_add(uuid, bytea, jsonb, text) IS
  'Saves a new passkey and signs in. With an invite token, the invite must be open and this user''s, and is used up. '
  'SECURITY DEFINER: passkeyd''s role has no table access.';

CREATE FUNCTION auth_private.pk_credential(credential_id bytea)
RETURNS TABLE (user_id uuid, credential jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$ SELECT p.user_id, p.credential FROM auth_private.passkeys p WHERE p.credential_id = $1 $$;

CREATE FUNCTION auth_private.pk_login(credential_id bytea, credential jsonb) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  u auth_private.users;
BEGIN
  UPDATE auth_private.passkeys p SET credential = pk_login.credential, last_used = now()
   WHERE p.credential_id = pk_login.credential_id;
  SELECT x.* INTO u FROM auth_private.users x JOIN auth_private.passkeys p ON p.user_id = x.id
   WHERE p.credential_id = pk_login.credential_id AND x.active;
  IF u.id IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE auth_private.users x SET last_login = now() WHERE x.id = u.id;
  RETURN json_build_object('token', auth_private.token_for(u));
END $$;
COMMENT ON FUNCTION auth_private.pk_login(bytea, jsonb) IS
  'After passkeyd verified a sign-in: stores the passkey''s new sign count and returns a token, or NULL for an '
  'account that is turned off. SECURITY DEFINER: passkeyd''s role has no table access.';

-- For the admin ----------------------------------------------------------------------------------

CREATE FUNCTION api.refresh() RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  u auth_private.users := auth_private.me();
BEGIN
  IF u.id IS NULL THEN
    PERFORM set_config('response.status', '401', true);
    RETURN json_build_object('message', 'Please sign in again');
  END IF;
  RETURN json_build_object('token', auth_private.token_for(u));
END $$;
COMMENT ON FUNCTION api.refresh() IS
  'A fresh token with the account''s current role, name and workspace. The admin calls it on load and when its tab is '
  'shown again, so changes show at once and a turned-off account is signed out. SECURITY DEFINER: reads the accounts.';

CREATE FUNCTION api.switch_workspace(workspace_id bigint) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  u auth_private.users := auth_private.me();
BEGIN
  IF u.id IS NULL THEN
    PERFORM set_config('response.status', '401', true);
    RETURN json_build_object('message', 'Please sign in again');
  END IF;
  IF u.role <> 'superadmin' THEN
    RAISE EXCEPTION 'Only the superadmin can switch workspaces' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT FROM plot.workspace c WHERE c.id = switch_workspace.workspace_id) THEN
    RAISE EXCEPTION 'There is no such workspace' USING ERRCODE = 'no_data_found';
  END IF;
  UPDATE auth_private.users x SET workspace_id = switch_workspace.workspace_id WHERE x.id = u.id RETURNING x.* INTO u;
  RETURN json_build_object('token', auth_private.token_for(u));
END $$;
COMMENT ON FUNCTION api.switch_workspace(bigint) IS
  'The superadmin works in another workspace: saves it as their current workspace and returns a token for it. '
  'Refused for editors. SECURITY DEFINER: changes the account.';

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
  'A one-time passkey invite link, good for 24 hours. From psql: SELECT auth_private.invite(<user id>, ''psql'');';

CREATE FUNCTION api.create_passkey_invite(user_id uuid) RETURNS json
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$ SELECT auth_private.invite($1, (auth_private.me()).email) $$;
COMMENT ON FUNCTION api.create_passkey_invite(uuid) IS
  'Superadmin only: an invite link for an account. SECURITY DEFINER: writes the invites.';

CREATE FUNCTION api.remove_passkeys(user_id uuid) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  n int;
BEGIN
  DELETE FROM auth_private.passkeys p WHERE p.user_id = remove_passkeys.user_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN json_build_object('removed', n);
END $$;
COMMENT ON FUNCTION api.remove_passkeys(uuid) IS
  'Superadmin only: removes all of an account''s passkeys (a lost device). SECURITY DEFINER: writes the passkeys.';

-- Not security_invoker on purpose: the accounts are in auth_private, which no app role can read. Only the superadmin
-- may use this view.
CREATE VIEW api.users AS
  SELECT u.id, u.email, u.name, u.role, u.workspace_id, u.active, u.last_login, u.created_at,
         (SELECT count(*) FROM auth_private.passkeys p WHERE p.user_id = u.id)::int AS passkeys
    FROM auth_private.users u;
COMMENT ON VIEW api.users IS 'Sign-in accounts (superadmin only). passkeys, last_login and created_at are read-only.';

-- From psql: SELECT auth_private.set_user('someone@example.com', 'Name', 'editor', 'Studio');
CREATE FUNCTION auth_private.set_user(email text, name text, role text, workspace text DEFAULT NULL) RETURNS uuid
LANGUAGE sql
SET search_path = pg_catalog, public
AS $$
  INSERT INTO auth_private.users (email, name, role, workspace_id)
  VALUES (lower(btrim($1)), $2, $3, (SELECT c.id FROM plot.workspace c WHERE c.name = $4))
  ON CONFLICT (email) DO UPDATE
    SET name = excluded.name, role = excluded.role, workspace_id = excluded.workspace_id, active = true
  RETURNING id
$$;
COMMENT ON FUNCTION auth_private.set_user(text, text, text, text) IS
  'Adds or updates an account from psql; then make its invite link with auth_private.invite.';

RESET ROLE;

ALTER FUNCTION auth_private.jwt_key() OWNER TO partyplot_key_reader;
REVOKE EXECUTE ON FUNCTION auth_private.jwt_key() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_private.jwt_key() TO partyplot_owner;

GRANT EXECUTE ON FUNCTION
  auth_private.pk_user_by_invite(text), auth_private.pk_user_by_email(text), auth_private.pk_user_by_id(uuid),
  auth_private.pk_credentials(uuid), auth_private.pk_add(uuid, bytea, jsonb, text),
  auth_private.pk_credential(bytea), auth_private.pk_login(bytea, jsonb)
  TO partyplot_passkey;
GRANT EXECUTE ON FUNCTION api.refresh(), api.switch_workspace(bigint) TO partyplot_editor;
GRANT EXECUTE ON FUNCTION api.create_passkey_invite(uuid), api.remove_passkeys(uuid) TO partyplot_superadmin;
GRANT SELECT, INSERT, UPDATE, DELETE ON api.users TO partyplot_superadmin;

COMMIT;
