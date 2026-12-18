-- Workspaces, and the rule that keeps them apart.
-- A workspace is one person's or team's studio: its series, library, takes and storage never mix with another's.
-- Every workspace table has workspace_id and is limited by forced row security to the workspace in the signed-in
-- token (plot.current_workspace()). An editor belongs to one workspace; the superadmin works in one at a time and
-- switches (api.switch_workspace, 002-sign-in.sql). The worker (partyplot_worker) serves every workspace.

BEGIN;

SET ROLE partyplot_owner;

CREATE FUNCTION plot.current_workspace() RETURNS bigint
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'workspace_id')::bigint $$;
COMMENT ON FUNCTION plot.current_workspace() IS
  'The workspace the request works in: workspace_id in the signed-in token. NULL (no rows anywhere) without one.';
GRANT EXECUTE ON FUNCTION plot.current_workspace() TO partyplot_editor, partyplot_worker;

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
  name       text NOT NULL
             CONSTRAINT workspace_name_unique UNIQUE
             CONSTRAINT workspace_name_trimmed CHECK (name = btrim(name) AND name <> ''),
  notes      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE plot.workspace IS 'A studio. Everything else belongs to exactly one workspace.';
CREATE TRIGGER touch BEFORE UPDATE ON plot.workspace FOR EACH ROW EXECUTE FUNCTION plot.touch();

-- Row security is on but not forced: the sign-in functions, owned by partyplot_owner, read every workspace.
ALTER TABLE plot.workspace ENABLE ROW LEVEL SECURITY;
CREATE POLICY workspace_visible ON plot.workspace
  USING (current_user = 'partyplot_superadmin' OR id = plot.current_workspace())
  WITH CHECK (current_user = 'partyplot_superadmin');
CREATE POLICY worker_sees_all ON plot.workspace FOR SELECT TO partyplot_worker USING (true);
COMMENT ON POLICY workspace_visible ON plot.workspace IS
  'An editor sees only their own workspace; the superadmin sees every workspace, to switch between them.';
GRANT SELECT ON plot.workspace TO partyplot_editor, partyplot_worker;
GRANT INSERT, UPDATE, DELETE ON plot.workspace TO partyplot_superadmin;

CREATE VIEW api.workspace WITH (security_invoker = true) AS
  SELECT id, name, notes, created_at, updated_at FROM plot.workspace;
GRANT SELECT ON api.workspace TO partyplot_editor;
GRANT INSERT, UPDATE, DELETE ON api.workspace TO partyplot_superadmin;

-- Every workspace table calls this once, in the migration that creates it.
CREATE FUNCTION plot.keep_workspace_apart(t regclass) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute a
                  WHERE a.attrelid = t AND a.attname = 'workspace_id' AND a.attnotnull AND NOT a.attisdropped) THEN
    RAISE EXCEPTION '% needs workspace_id bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace', t;
  END IF;
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('CREATE POLICY same_workspace ON %s USING (workspace_id = plot.current_workspace()) '
                 'WITH CHECK (workspace_id = plot.current_workspace())', t);
  EXECUTE format('CREATE POLICY worker_all_workspaces ON %s TO partyplot_worker USING (true) WITH CHECK (true)', t);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %s TO partyplot_editor', t);
  EXECUTE format('GRANT DELETE ON %s TO partyplot_superadmin', t);
  EXECUTE format('GRANT SELECT ON %s TO partyplot_worker', t);
END $$;
COMMENT ON FUNCTION plot.keep_workspace_apart(regclass) IS
  'Makes a table a workspace table: forced row security limited to plot.current_workspace() for reading and writing, '
  'editors read, add and change, only the superadmin deletes, the worker reads every workspace (each table grants it '
  'any writes it needs). Child tables also reference their parent by (workspace_id, parent_id), so a row can never '
  'point at another workspace''s row.';

RESET ROLE;

COMMIT;
