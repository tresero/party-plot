-- Workspaces, who works in them, and what each person may do there.
--
-- A workspace is one person's or team's studio: its series, library, takes, storage and OpenRouter key never mix
-- with another's. Every workspace table has workspace_id and forced row security that limits it to the workspace in
-- the signed-in token (plot.current_workspace()); the token is only issued for a workspace the person is a member of
-- (003-sign-in.sql). The worker (partyplot_worker) serves every workspace.
--
-- What a member may do comes from their role, and a role is just a name and a set of permissions from plot.permission.
-- Each workspace has its own roles (Owner, Editor and Viewer to start with) and may change them or add more. Seeing a
-- workspace's work needs no permission: every member sees it.

BEGIN;

SET ROLE partyplot_owner;

CREATE FUNCTION plot.current_workspace() RETURNS bigint
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'workspace_id')::bigint $$;
COMMENT ON FUNCTION plot.current_workspace() IS
  'The workspace the request works in: workspace_id in the signed-in token. NULL (no rows anywhere) without one.';

CREATE FUNCTION plot.touch() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;
COMMENT ON FUNCTION plot.touch() IS 'BEFORE UPDATE trigger: sets updated_at.';

CREATE TABLE plot.workspace (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text NOT NULL CONSTRAINT workspace_name_trimmed CHECK (name = btrim(name) AND name <> ''),
  notes      text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE plot.workspace IS
  'A studio. Everything else belongs to exactly one workspace. Names need not be unique: workspaces of unrelated '
  'people never see each other.';
CREATE TRIGGER touch BEFORE UPDATE ON plot.workspace FOR EACH ROW EXECUTE FUNCTION plot.touch();

-- The permissions, the only list of them. Roles are made of these; plot.can() checks them.
CREATE TABLE plot.permission (
  name        text PRIMARY KEY,
  position    int NOT NULL UNIQUE,
  description text NOT NULL
);
INSERT INTO plot.permission VALUES
  ('edit', 1, 'Make and change series, episodes, clips and the library; import scripts; keep or reject takes'),
  ('generate', 2, 'Generate takes and library images, paid from the workspace''s OpenRouter key'),
  ('delete', 3, 'Delete series, episodes, clips, takes and library items'),
  ('members', 4, 'Invite and remove people, and change roles and spending limits, their own included'),
  ('settings', 5, 'Change the workspace''s name, storage and OpenRouter key');
COMMENT ON TABLE plot.permission IS 'What a role can allow. Seeing the workspace''s work needs none.';

CREATE TABLE plot.role (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace ON DELETE CASCADE,
  name         text NOT NULL CONSTRAINT role_name_trimmed CHECK (name = btrim(name) AND name <> ''),
  permissions  text[] NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
CREATE UNIQUE INDEX role_name_unique ON plot.role (workspace_id, lower(name));
COMMENT ON TABLE plot.role IS 'A workspace''s role: a name and the permissions (plot.permission) it gives.';
CREATE TRIGGER touch BEFORE UPDATE ON plot.role FOR EACH ROW EXECUTE FUNCTION plot.touch();

CREATE FUNCTION plot.known_permissions() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  unknown text := (SELECT string_agg(p, ', ') FROM unnest(NEW.permissions) p
                    WHERE p NOT IN (SELECT x.name FROM plot.permission x));
BEGIN
  IF unknown IS NOT NULL THEN
    RAISE EXCEPTION 'There is no permission %', unknown USING ERRCODE = 'foreign_key_violation';
  END IF;
  NEW.permissions := ARRAY(SELECT x.name FROM plot.permission x WHERE x.name = ANY (NEW.permissions) ORDER BY x.position);
  RETURN NEW;
END $$;
CREATE TRIGGER known_permissions BEFORE INSERT OR UPDATE OF permissions ON plot.role
  FOR EACH ROW EXECUTE FUNCTION plot.known_permissions();

CREATE TABLE plot.member (
  workspace_id  bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES auth_private.users ON DELETE CASCADE,
  role_id       bigint NOT NULL,
  monthly_limit numeric(10, 2) CONSTRAINT member_limit_positive CHECK (monthly_limit >= 0),
  last_used_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id),
  FOREIGN KEY (workspace_id, role_id) REFERENCES plot.role (workspace_id, id)
);
CREATE INDEX ON plot.member (user_id);
CREATE INDEX ON plot.member (role_id);
COMMENT ON TABLE plot.member IS
  'Who works in a workspace, with which role. monthly_limit: dollars they may spend on generations each calendar '
  'month (NULL: no limit). last_used_at: when they last worked here, so signing in returns them to it.';

-- Whether the signed-in person may do this in the workspace they are working in.
CREATE FUNCTION plot.can(permission text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (SELECT FROM plot.member m JOIN plot.role r ON r.id = m.role_id
                  WHERE m.workspace_id = plot.current_workspace() AND m.user_id = plot.current_person()
                    AND $1 = ANY (r.permissions))
$$;
COMMENT ON FUNCTION plot.can(text) IS
  'Whether the signed-in person''s role in the current workspace gives this permission. SECURITY DEFINER: reads '
  'the memberships of the current workspace only.';

-- For functions that act on a person's behalf: refuses, saying which permission is missing.
CREATE FUNCTION plot.require(permission text) RETURNS void
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT plot.can(permission) THEN
    RAISE EXCEPTION 'Your role in this workspace doesn''t allow this'
      USING ERRCODE = 'insufficient_privilege', DETAIL = format('It needs the %s permission.', permission);
  END IF;
END $$;

-- Every workspace table calls this once, in the migration that creates it. make, change and remove name the
-- permission needed to add, change and delete rows.
CREATE FUNCTION plot.keep_workspace_apart(t regclass, make text DEFAULT 'edit', change text DEFAULT 'edit',
                                          remove text DEFAULT 'delete') RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  here constant text := 'workspace_id = plot.current_workspace()';
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute a
                  WHERE a.attrelid = t AND a.attname = 'workspace_id' AND a.attnotnull AND NOT a.attisdropped) THEN
    RAISE EXCEPTION '% needs workspace_id bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace', t;
  END IF;
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('CREATE POLICY see ON %s FOR SELECT USING (%s)', t, here);
  EXECUTE format('CREATE POLICY make ON %s FOR INSERT WITH CHECK (%s AND (SELECT plot.can(%L)))', t, here, make);
  EXECUTE format('CREATE POLICY change ON %s FOR UPDATE USING (%s AND (SELECT plot.can(%L))) WITH CHECK (%s)',
                 t, here, change, here);
  EXECUTE format('CREATE POLICY remove ON %s FOR DELETE USING (%s AND (SELECT plot.can(%L)))', t, here, remove);
  EXECUTE format('CREATE POLICY worker_all_workspaces ON %s TO partyplot_worker USING (true) WITH CHECK (true)', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO partyplot_member', t);
  EXECUTE format('GRANT SELECT ON %s TO partyplot_worker', t);
END $$;
COMMENT ON FUNCTION plot.keep_workspace_apart(regclass, text, text, text) IS
  'Makes a table a workspace table: forced row security limited to plot.current_workspace(); every member reads it, '
  'adding, changing and deleting need the permissions named; the worker reads every workspace (each table grants it '
  'any writes it needs). Child tables also reference their parent by (workspace_id, parent_id), so a row can never '
  'point at another workspace''s row.';

DO $$
BEGIN
  PERFORM plot.keep_workspace_apart('plot.role', 'members', 'members', 'members');
  PERFORM plot.keep_workspace_apart('plot.member', 'members', 'members', 'members');
END $$;
-- Not forced on these two: signing in (003-sign-in.sql) reads a person's memberships in every workspace. Members are
-- still held to their own workspace; the functions that read across are owned by partyplot_owner and say why.
ALTER TABLE plot.role NO FORCE ROW LEVEL SECURITY;
ALTER TABLE plot.member NO FORCE ROW LEVEL SECURITY;

-- The workspace itself: members see the one they work in, and change it with the settings permission. Adding and
-- removing workspaces is for platform admins (006-people.sql).
ALTER TABLE plot.workspace ENABLE ROW LEVEL SECURITY;
CREATE POLICY see ON plot.workspace FOR SELECT USING (id = plot.current_workspace());
CREATE POLICY change ON plot.workspace FOR UPDATE
  USING (id = plot.current_workspace() AND (SELECT plot.can('settings'))) WITH CHECK (id = plot.current_workspace());
CREATE POLICY worker_all_workspaces ON plot.workspace FOR SELECT TO partyplot_worker USING (true);
GRANT SELECT, UPDATE (name, notes) ON plot.workspace TO partyplot_member;
GRANT SELECT ON plot.workspace TO partyplot_worker;
GRANT SELECT ON plot.permission TO partyplot_member;

-- A new workspace starts with three roles, which it may change.
CREATE FUNCTION plot.first_roles() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  INSERT INTO plot.role (workspace_id, name, permissions) VALUES
    (NEW.id, 'Owner', ARRAY(SELECT p.name FROM plot.permission p)),
    (NEW.id, 'Editor', '{edit,generate}'),
    (NEW.id, 'Viewer', '{}');
  RETURN NULL;
END $$;
CREATE TRIGGER first_roles AFTER INSERT ON plot.workspace FOR EACH ROW EXECUTE FUNCTION plot.first_roles();

-- Someone in every workspace can always manage its people, so a workspace can't lock itself out: a change that would
-- leave a workspace with no member whose role has the members permission is refused (so is removing its last
-- member, or the account of its last manager). A workspace being deleted is not checked. SECURITY DEFINER: a change
-- (deleting an account) can reach workspaces the person making it is not working in.
CREATE FUNCTION plot.keep_a_manager() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF EXISTS (SELECT FROM old_rows o JOIN plot.workspace w ON w.id = o.workspace_id
              WHERE NOT EXISTS (SELECT FROM plot.member m JOIN plot.role r ON r.id = m.role_id
                                 WHERE m.workspace_id = w.id AND 'members' = ANY (r.permissions))) THEN
    RAISE EXCEPTION 'Someone in the workspace must keep a role that can manage its people'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER keep_a_manager_update AFTER UPDATE ON plot.member
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION plot.keep_a_manager();
CREATE TRIGGER keep_a_manager_delete AFTER DELETE ON plot.member
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION plot.keep_a_manager();
CREATE TRIGGER keep_a_manager_update AFTER UPDATE ON plot.role
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION plot.keep_a_manager();

-- A new workspace and its first member, who gets the Owner role.
CREATE FUNCTION plot.add_workspace(name text, owner uuid) RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  ws bigint;
BEGIN
  INSERT INTO plot.workspace (name) VALUES (btrim(add_workspace.name)) RETURNING id INTO ws;
  INSERT INTO plot.member (workspace_id, user_id, role_id, last_used_at)
  SELECT ws, owner, r.id, now() FROM plot.role r WHERE r.workspace_id = ws AND r.name = 'Owner';
  RETURN ws;
END $$;

RESET ROLE;

GRANT EXECUTE ON FUNCTION plot.current_workspace(), plot.can(text) TO partyplot_member, partyplot_worker;
GRANT EXECUTE ON FUNCTION plot.require(text) TO partyplot_member;

COMMIT;
