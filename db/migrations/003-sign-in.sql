-- Signing in, and the token every request carries.
-- The Go service passkeyd (services/) checks a passkey and logs in as partyplot_passkey (peer auth, no password), which
-- may only call the pk_* functions below. They return the app's own 8-hour HS256 token, which says only who is asking
-- and where:  iss partyplot, sub (account id), role partyplot_member, workspace_id, iat, exp.
-- Everything else (name, permissions, other workspaces) is read live from api.me, so a change shows at once.
-- PostgREST checks the token with the same key; api.check_session then checks it against the accounts on every
-- request.

BEGIN;

SET ROLE partyplot_owner;

-- The workspace a person works in after signing in: the one they last used.
CREATE FUNCTION auth_private.last_workspace(user_id uuid) RETURNS bigint
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT m.workspace_id FROM plot.member m WHERE m.user_id = $1
   ORDER BY m.last_used_at DESC NULLS LAST, m.created_at LIMIT 1
$$;

CREATE FUNCTION auth_private.token_for(u auth_private.users, ws bigint) RETURNS text
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  claims jsonb := jsonb_build_object(
    'iss', 'partyplot', 'sub', u.id, 'role', 'partyplot_member', 'workspace_id', ws,
    'iat', extract(epoch FROM now())::bigint, 'exp', extract(epoch FROM now() + interval '8 hours')::bigint);
  seg text := auth_private.b64url(convert_to('{"alg":"HS256","typ":"JWT"}', 'UTF8'))
              || '.' || auth_private.b64url(convert_to(claims::text, 'UTF8'));
BEGIN
  RETURN seg || '.' || auth_private.b64url(
    hmac(convert_to(seg, 'UTF8'), convert_to(auth_private.jwt_key(), 'UTF8'), 'sha256'));
END $$;
COMMENT ON FUNCTION auth_private.token_for(auth_private.users, bigint) IS
  'The app''s 8-hour token for an account, working in workspace ws (NULL: in none, e.g. a platform admin who is no '
  'member anywhere).';

-- For passkeyd -----------------------------------------------------------------------------------

CREATE FUNCTION auth_private.signed_in(u auth_private.users) RETURNS json
LANGUAGE sql
SET search_path = pg_catalog, public
AS $$
  UPDATE auth_private.users x SET last_login = now() WHERE x.id = u.id;
  SELECT json_build_object('token', auth_private.token_for(u, auth_private.last_workspace(u.id)));
$$;

CREATE FUNCTION auth_private.pk_user_by_invite(token text)
RETURNS TABLE (id uuid, email text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
  SELECT u.id, u.email, u.name
    FROM auth_private.passkey_invites i JOIN auth_private.users u ON u.id = i.user_id
   WHERE i.token_hash = sha256(convert_to(token, 'UTF8'))
     AND i.used_at IS NULL AND i.expires_at > now() AND u.active
$$;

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
  RETURN auth_private.signed_in(u);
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
  RETURN auth_private.signed_in(u);
END $$;
COMMENT ON FUNCTION auth_private.pk_login(bytea, jsonb) IS
  'After passkeyd verified a sign-in: stores the passkey''s new sign count and returns a token, or NULL for an '
  'account that is turned off. SECURITY DEFINER: passkeyd''s role has no table access.';

-- Every request ----------------------------------------------------------------------------------

-- PostgREST db-pre-request. A token is good for 8 hours and PostgREST checks only its signature, so without this an
-- account that was turned off or removed from a workspace kept its access until the token ran out.
CREATE FUNCTION api.check_session() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  ws bigint := plot.current_workspace();
BEGIN
  IF coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'partyplot_anon')
     = 'partyplot_anon' THEN
    RETURN;
  END IF;
  IF (auth_private.me()).id IS NULL THEN
    RAISE EXCEPTION 'Please sign in again' USING ERRCODE = 'PT401';
  END IF;
  IF ws IS NOT NULL AND current_setting('request.path', true) <> '/rpc/refresh'
     AND NOT EXISTS (SELECT FROM plot.member m WHERE m.workspace_id = ws AND m.user_id = plot.current_person()) THEN
    RAISE EXCEPTION 'Please sign in again' USING ERRCODE = 'PT401', HINT = 'No longer a member of this workspace';
  END IF;
END $$;
COMMENT ON FUNCTION api.check_session() IS
  'PostgREST db-pre-request: refuses (401) a token whose account is gone or turned off, or whose workspace the '
  'person no longer belongs to. api.refresh only needs the account to be active. SECURITY DEFINER: reads the '
  'accounts and every workspace''s members.';

-- For the admin ----------------------------------------------------------------------------------

CREATE FUNCTION api.me() RETURNS json
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT json_build_object(
    'id', u.id, 'email', u.email, 'name', u.name, 'platform_admin', u.platform_admin,
    'workspace_id', plot.current_workspace(),
    'permissions', ARRAY(SELECT p.name FROM plot.permission p WHERE plot.can(p.name) ORDER BY p.position),
    'workspaces', coalesce((SELECT json_agg(json_build_object('id', w.id, 'name', w.name, 'role', r.name) ORDER BY w.name)
                              FROM plot.member m JOIN plot.workspace w ON w.id = m.workspace_id
                              JOIN plot.role r ON r.id = m.role_id
                             WHERE m.user_id = u.id), '[]'))
    FROM auth_private.me() u
$$;
COMMENT ON FUNCTION api.me() IS
  'Who is signed in: account, platform_admin, the current workspace and what they may do in it, and every workspace '
  'they belong to with their role there. SECURITY DEFINER: reads the account and its memberships everywhere.';

CREATE FUNCTION api.refresh() RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  u  auth_private.users := auth_private.me();
  ws bigint := plot.current_workspace();
BEGIN
  IF u.id IS NULL THEN
    PERFORM set_config('response.status', '401', true);
    RETURN json_build_object('message', 'Please sign in again');
  END IF;
  IF ws IS NULL OR NOT EXISTS (SELECT FROM plot.member m WHERE m.workspace_id = ws AND m.user_id = u.id) THEN
    ws := auth_private.last_workspace(u.id);
  END IF;
  RETURN json_build_object('token', auth_private.token_for(u, ws));
END $$;
COMMENT ON FUNCTION api.refresh() IS
  'A fresh token, in the same workspace while the person still belongs to it (else the one they last used). The '
  'admin calls it on load and when its tab is shown again. SECURITY DEFINER: reads the account and its memberships.';

CREATE FUNCTION api.switch_workspace(workspace_id bigint) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  u auth_private.users := auth_private.me();
BEGIN
  UPDATE plot.member m SET last_used_at = now()
   WHERE m.workspace_id = switch_workspace.workspace_id AND m.user_id = u.id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'You are not a member of that workspace' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN json_build_object('token', auth_private.token_for(u, switch_workspace.workspace_id));
END $$;
COMMENT ON FUNCTION api.switch_workspace(bigint) IS
  'Works in another of the person''s workspaces: returns a token for it and remembers it for the next sign-in. '
  'SECURITY DEFINER: reads and stamps the person''s memberships.';

RESET ROLE;

GRANT EXECUTE ON FUNCTION
  auth_private.pk_user_by_invite(text), auth_private.pk_user_by_id(uuid), auth_private.pk_credentials(uuid),
  auth_private.pk_add(uuid, bytea, jsonb, text), auth_private.pk_credential(bytea), auth_private.pk_login(bytea, jsonb)
  TO partyplot_passkey;
GRANT EXECUTE ON FUNCTION api.check_session() TO partyplot_anon, partyplot_member;
GRANT EXECUTE ON FUNCTION api.me(), api.refresh(), api.switch_workspace(bigint) TO partyplot_member;

COMMIT;
