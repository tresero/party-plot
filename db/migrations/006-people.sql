-- Running a workspace (its settings, roles and members) and running the server (platform admins: every workspace and
-- account). Invite-only: nobody makes their own account; a member with the members permission invites people into
-- their workspace, and a platform admin starts a new workspace for someone.

BEGIN;

SET ROLE partyplot_owner;

-- The workspace ---------------------------------------------------------------------------------

CREATE VIEW api.workspace WITH (security_invoker = true) AS
  SELECT w.id, w.name, w.notes, w.created_at, w.updated_at,
         plot.has_storage() AS has_storage, plot.has_openrouter_key() AS has_openrouter_key
    FROM plot.workspace w;
COMMENT ON VIEW api.workspace IS
  'The workspace the person works in. Name and notes change with the settings permission; storage and the OpenRouter '
  'key through api.set_storage and api.set_openrouter_key.';

CREATE VIEW api.permission WITH (security_invoker = true) AS
  SELECT p.name AS id, p.position, p.description FROM plot.permission p;

CREATE VIEW api.role WITH (security_invoker = true) AS
  SELECT r.id, r.name, r.permissions, r.created_at, r.updated_at,
         (SELECT count(*) FROM plot.member m WHERE m.role_id = r.id)::int AS members
    FROM plot.role r;
COMMENT ON VIEW api.role IS 'The workspace''s roles. Adding, changing and deleting them needs the members permission.';

-- Not security_invoker on purpose: names and emails are in auth_private. Every member sees who else works here.
CREATE VIEW api.member AS
  SELECT m.user_id AS id, u.email, u.name, m.role_id, m.monthly_limit,
         plot.spent_this_month(m.workspace_id, m.user_id) AS spent_this_month,
         u.last_login IS NULL AS invited, u.last_login, m.created_at
    FROM plot.member m JOIN auth_private.users u ON u.id = m.user_id
   WHERE m.workspace_id = plot.current_workspace();
COMMENT ON VIEW api.member IS
  'The people in the workspace. invited: they have not signed in yet. Changed through api.invite_member, '
  'api.set_member and api.remove_member.';

CREATE FUNCTION api.invite_member(email text, name text, role_id bigint, monthly_limit numeric DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  person uuid;
BEGIN
  PERFORM plot.require('members');
  IF NOT EXISTS (SELECT FROM plot.role r WHERE r.id = invite_member.role_id
                                          AND r.workspace_id = plot.current_workspace()) THEN
    RAISE EXCEPTION 'There is no such role in this workspace' USING ERRCODE = 'no_data_found';
  END IF;
  person := auth_private.account(email, name);
  INSERT INTO plot.member (workspace_id, user_id, role_id, monthly_limit)
  VALUES (plot.current_workspace(), person, invite_member.role_id, invite_member.monthly_limit)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    RAISE EXCEPTION '% is already a member', lower(btrim(email)) USING ERRCODE = 'unique_violation';
  END IF;
  RETURN json_build_object('id', person, 'invite',
    CASE WHEN auth_private.has_no_passkey(person) THEN auth_private.invite(person, (auth_private.me()).email) END);
END $$;
COMMENT ON FUNCTION api.invite_member(text, text, bigint, numeric) IS
  'Adds someone to the workspace (members permission). Someone new gets an account and an invite link to send them '
  '(invite); someone who already has a passkey just finds the workspace in their list. SECURITY DEFINER: adds the '
  'account.';

CREATE FUNCTION api.set_member(user_id uuid, role_id bigint, monthly_limit numeric) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM plot.require('members');
  UPDATE plot.member m SET role_id = set_member.role_id, monthly_limit = set_member.monthly_limit
   WHERE m.user_id = set_member.user_id AND m.workspace_id = plot.current_workspace();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'They are not a member of this workspace' USING ERRCODE = 'no_data_found';
  END IF;
END $$;
COMMENT ON FUNCTION api.set_member(uuid, bigint, numeric) IS 'A member''s role and monthly limit (members permission).';

CREATE FUNCTION api.remove_member(user_id uuid) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM plot.require('members');
  DELETE FROM plot.member m WHERE m.user_id = remove_member.user_id AND m.workspace_id = plot.current_workspace();
END $$;
COMMENT ON FUNCTION api.remove_member(uuid) IS
  'Takes someone out of the workspace (members permission). Their account and their other workspaces stay.';

CREATE FUNCTION api.member_invite_link(user_id uuid) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM plot.require('members');
  IF NOT EXISTS (SELECT FROM plot.member m WHERE m.user_id = member_invite_link.user_id
                                            AND m.workspace_id = plot.current_workspace()) THEN
    RAISE EXCEPTION 'They are not a member of this workspace' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT auth_private.has_no_passkey(user_id) THEN
    RAISE EXCEPTION 'They have already signed in. If they lost their passkey, a platform admin can send a new link'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN auth_private.invite(user_id, (auth_private.me()).email);
END $$;
COMMENT ON FUNCTION api.member_invite_link(uuid) IS
  'A new invite link for a member who has not made a passkey yet (members permission). SECURITY DEFINER: writes the '
  'invites.';

-- The server (platform admins) ------------------------------------------------------------------

CREATE FUNCTION auth_private.require_platform_admin() RETURNS void
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT plot.is_platform_admin() THEN
    RAISE EXCEPTION 'Only a platform admin can do this' USING ERRCODE = 'insufficient_privilege';
  END IF;
END $$;

-- Not security_invoker on purpose: lists every workspace, to platform admins only (no rows for anyone else).
CREATE VIEW api.all_workspaces AS
  SELECT w.id, w.name, w.notes, w.created_at,
         (SELECT count(*) FROM plot.member m WHERE m.workspace_id = w.id)::int AS members,
         ARRAY(SELECT u.email FROM plot.member m JOIN plot.role r ON r.id = m.role_id
                 JOIN auth_private.users u ON u.id = m.user_id
                WHERE m.workspace_id = w.id AND 'members' = ANY (r.permissions) ORDER BY u.email) AS managers
    FROM plot.workspace w
   WHERE plot.is_platform_admin();
COMMENT ON VIEW api.all_workspaces IS
  'Every workspace on the server (platform admins). Deleting one deletes everything in it; its files stay in its '
  'bucket. managers: who can manage its people.';

CREATE FUNCTION api.create_workspace(name text, owner_email text, owner_name text) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  person uuid;
  ws     bigint;
BEGIN
  PERFORM auth_private.require_platform_admin();
  person := auth_private.account(owner_email, owner_name);
  ws := plot.add_workspace(name, person);
  RETURN json_build_object('id', ws, 'invite',
    CASE WHEN auth_private.has_no_passkey(person) THEN auth_private.invite(person, (auth_private.me()).email) END);
END $$;
COMMENT ON FUNCTION api.create_workspace(text, text, text) IS
  'Starts a workspace for someone (platform admins), who becomes its Owner. Someone new gets an account and an invite '
  'link to send them. SECURITY DEFINER: adds the workspace and the account.';

-- Not security_invoker on purpose: the accounts are in auth_private. Platform admins only (no rows for anyone else).
CREATE VIEW api.account AS
  SELECT u.id, u.email, u.name, u.platform_admin, u.active, u.last_login, u.created_at,
         (SELECT count(*) FROM auth_private.passkeys p WHERE p.user_id = u.id)::int AS passkeys,
         ARRAY(SELECT w.name FROM plot.member m JOIN plot.workspace w ON w.id = m.workspace_id
                WHERE m.user_id = u.id ORDER BY w.name) AS workspaces
    FROM auth_private.users u
   WHERE plot.is_platform_admin();
COMMENT ON VIEW api.account IS
  'Every account on the server (platform admins). active: false signs them out everywhere. Deleting an account takes '
  'it out of every workspace; what it made stays.';

CREATE FUNCTION api.account_invite_link(user_id uuid) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM auth_private.require_platform_admin();
  RETURN auth_private.invite(user_id, (auth_private.me()).email);
END $$;
COMMENT ON FUNCTION api.account_invite_link(uuid) IS
  'A new passkey link for any account, e.g. a lost device (platform admins). SECURITY DEFINER: writes the invites.';

CREATE FUNCTION api.remove_passkeys(user_id uuid) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  n int;
BEGIN
  PERFORM auth_private.require_platform_admin();
  DELETE FROM auth_private.passkeys p WHERE p.user_id = remove_passkeys.user_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN json_build_object('removed', n);
END $$;
COMMENT ON FUNCTION api.remove_passkeys(uuid) IS
  'Removes all of an account''s passkeys, e.g. a stolen device (platform admins). SECURITY DEFINER: writes the passkeys.';

-- From psql, on a new server: the first platform admin, their workspace and their invite link (deploy/README.md).
CREATE FUNCTION auth_private.first_account(email text, name text, workspace text) RETURNS json
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  person uuid := auth_private.account(email, name);
BEGIN
  UPDATE auth_private.users u SET platform_admin = true WHERE u.id = person;
  PERFORM plot.add_workspace(workspace, person);
  RETURN auth_private.invite(person, 'psql');
END $$;

RESET ROLE;

GRANT SELECT, UPDATE (name, notes) ON api.workspace TO partyplot_member;
GRANT SELECT ON api.permission, api.member TO partyplot_member;
GRANT SELECT, INSERT, UPDATE, DELETE ON api.role TO partyplot_member;
GRANT SELECT, UPDATE (name, notes), DELETE ON api.all_workspaces TO partyplot_member;
GRANT SELECT, UPDATE (name, platform_admin, active), DELETE ON api.account TO partyplot_member;
GRANT EXECUTE ON FUNCTION api.invite_member(text, text, bigint, numeric), api.set_member(uuid, bigint, numeric),
  api.remove_member(uuid), api.member_invite_link(uuid), api.create_workspace(text, text, text),
  api.account_invite_link(uuid), api.remove_passkeys(uuid) TO partyplot_member;

COMMIT;
