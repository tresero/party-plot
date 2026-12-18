-- Every request re-checks its token against the account (PostgREST db-pre-request = "api.check_session").
-- A token is good for 8 hours and PostgREST checks only its signature, so without this an account that was turned
-- off or removed, demoted, or (for an editor) moved to another workspace kept its access until the token ran out.
-- It also holds the superadmin to one workspace at a time: a token for a workspace they have since switched away from
-- (another tab) is refused, except by api.refresh, which swaps it for a token for their current workspace.

BEGIN;

SET ROLE partyplot_owner;

CREATE FUNCTION api.check_session() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  c   jsonb := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}');
  u   auth_private.users;
  cid bigint;
BEGIN
  IF coalesce(c ->> 'role', 'partyplot_anon') = 'partyplot_anon' THEN
    RETURN;
  END IF;
  SELECT * INTO u FROM auth_private.users x
   WHERE c ->> 'iss' = 'partyplot' AND x.id = (c ->> 'sub')::uuid AND x.active AND 'partyplot_' || x.role = c ->> 'role';
  IF u.id IS NULL THEN
    RAISE EXCEPTION 'Please sign in again' USING ERRCODE = 'PT401';
  END IF;
  IF current_setting('request.path', true) = '/rpc/refresh' THEN
    RETURN;
  END IF;
  cid := coalesce(u.workspace_id, (SELECT min(x.id) FROM plot.workspace x));
  IF cid IS DISTINCT FROM (c ->> 'workspace_id')::bigint THEN
    RAISE EXCEPTION 'Please sign in again' USING ERRCODE = 'PT401',
      HINT = 'The token is for another workspace than the account''s current one';
  END IF;
END $$;
COMMENT ON FUNCTION api.check_session() IS
  'PostgREST db-pre-request: refuses (401) a token whose account is gone, turned off, has another role now, or works in '
  'another workspace now. api.refresh only needs the account to be active with that role. SECURITY DEFINER: reads the '
  'accounts.';

RESET ROLE;

GRANT EXECUTE ON FUNCTION api.check_session() TO partyplot_anon, partyplot_editor;

COMMIT;
