-- Files leave the bucket when nothing refers to them any more, and library images have names.
--
-- Files keep their SHA-256 names in the bucket (004-storage.sql), so the same bytes are stored once and may be referred
-- to more than once. When a row lets a file go (it is deleted, or points at another file), the file is queued in
-- plot.file_check; the worker removes it from the bucket if nothing in a workspace using that bucket still refers to
-- it. Every new file is queued too, a day ahead, so an upload nothing ever used doesn't stay.
-- The names people see are in the app: an image's name is what its download is called.

BEGIN;

SET ROLE partyplot_owner;

-- Letting files go -------------------------------------------------------------------------------

CREATE TABLE plot.file_check (
  workspace_id bigint NOT NULL,
  key          text NOT NULL,
  due_at       timestamptz NOT NULL,
  error        text,
  PRIMARY KEY (workspace_id, key)
);
CREATE INDEX file_check_due ON plot.file_check (due_at);
COMMENT ON TABLE plot.file_check IS
  'Files the worker removes from a workspace''s bucket at due_at unless something still refers to them: one let go is '
  'due at once, a new one a day after it was named. error: why the bucket refused, last time (it is tried again in an '
  'hour). No foreign key: a deleted workspace''s rows are dropped by the worker, which no longer knows its bucket. '
  'Closed to members; the worker works through it.';

CREATE FUNCTION plot.check_file(ws bigint, key text, due timestamptz) RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  INSERT INTO plot.file_check (workspace_id, key, due_at) VALUES (ws, key, due)
  ON CONFLICT (workspace_id, key) DO UPDATE SET due_at = excluded.due_at, error = NULL
$$;
COMMENT ON FUNCTION plot.check_file(bigint, text, timestamptz) IS
  'Queues a file to be checked at due (the latest call wins). While the worker is removing it the row is locked, so a '
  'new upload of the same bytes waits and is queued again after. SECURITY DEFINER: writes plot.file_check.';

-- AFTER DELETE OR UPDATE trigger; its arguments name the key columns.
CREATE FUNCTION plot.let_files_go() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  col text;
  old_key text;
BEGIN
  FOREACH col IN ARRAY TG_ARGV LOOP
    old_key := to_jsonb(OLD) ->> col;
    IF old_key IS NOT NULL AND (TG_OP = 'DELETE' OR old_key IS DISTINCT FROM to_jsonb(NEW) ->> col) THEN
      PERFORM plot.check_file(OLD.workspace_id, old_key, now());
    END IF;
  END LOOP;
  RETURN NULL;
END $$;
COMMENT ON FUNCTION plot.let_files_go() IS
  'Queues the files a row lets go. SECURITY DEFINER: anyone who may delete the row may let its files go.';

CREATE TRIGGER let_files_go AFTER DELETE OR UPDATE OF file_key ON plot.element_image
  FOR EACH ROW EXECUTE FUNCTION plot.let_files_go('file_key');
CREATE TRIGGER let_files_go AFTER DELETE OR UPDATE OF voice_key ON plot.element
  FOR EACH ROW EXECUTE FUNCTION plot.let_files_go('voice_key');
CREATE TRIGGER let_files_go AFTER DELETE OR UPDATE OF video_key, last_frame_key ON plot.take
  FOR EACH ROW EXECUTE FUNCTION plot.let_files_go('video_key', 'last_frame_key');

-- Workspaces whose files land in the same place, the same bytes under the same key.
CREATE FUNCTION plot.workspaces_sharing_bucket(ws bigint) RETURNS SETOF bigint
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT ws
   UNION
  SELECT o.workspace_id
    FROM plot.storage s JOIN plot.storage o ON o.endpoint = s.endpoint AND o.bucket = s.bucket AND o.prefix = s.prefix
   WHERE s.workspace_id = ws
$$;
COMMENT ON FUNCTION plot.workspaces_sharing_bucket(bigint) IS
  'The workspace and every other whose bucket and folder are the same. SECURITY DEFINER: reads plot.storage.';

-- For the worker, which reads every workspace.
CREATE FUNCTION plot.file_in_use(ws bigint, key text) RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
  WITH here AS (SELECT plot.workspaces_sharing_bucket(ws) AS id)
  SELECT EXISTS (SELECT FROM plot.element_image i
                  WHERE i.workspace_id IN (SELECT id FROM here) AND i.file_key = file_in_use.key)
      OR EXISTS (SELECT FROM plot.element el
                  WHERE el.workspace_id IN (SELECT id FROM here) AND el.voice_key = file_in_use.key)
      OR EXISTS (SELECT FROM plot.take t
                  WHERE t.workspace_id IN (SELECT id FROM here) AND file_in_use.key IN (t.video_key, t.last_frame_key))
$$;

-- New files are queued as they are named; links can delete.
CREATE OR REPLACE FUNCTION plot.file_key(ws bigint, sha256 text, content_type text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  ext  text;
  kind text;
  key  text;
BEGIN
  IF sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'A file is named by its SHA-256, in lowercase hex' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT x.ext, x.kind INTO ext, kind FROM (VALUES
    ('image/png', 'png', 'images'), ('image/jpeg', 'jpg', 'images'), ('image/webp', 'webp', 'images'),
    ('audio/mpeg', 'mp3', 'audio'), ('audio/wav', 'wav', 'audio'), ('audio/x-wav', 'wav', 'audio'),
    ('audio/mp4', 'm4a', 'audio'), ('audio/x-m4a', 'm4a', 'audio'), ('audio/aac', 'aac', 'audio'),
    ('video/mp4', 'mp4', 'videos')) AS x (type, ext, kind)
   WHERE x.type = lower(content_type);
  IF ext IS NULL THEN
    RAISE EXCEPTION 'Files of type % can''t be stored', content_type USING ERRCODE = 'invalid_parameter_value';
  END IF;
  key := coalesce((SELECT s.prefix FROM plot.storage s WHERE s.workspace_id = ws), '') || kind || '/' || sha256 || '.' || ext;
  PERFORM plot.check_file(ws, key, now() + interval '1 day');
  RETURN key;
END $$;
COMMENT ON FUNCTION plot.file_key(bigint, text, text) IS
  'Where a new file goes, named by its SHA-256; queued to be removed in a day unless something refers to it by then.';
ALTER FUNCTION api.upload_url(text, text) VOLATILE;

CREATE OR REPLACE FUNCTION plot.sign_url(ws bigint, method text, key text, download_name text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  s       plot.storage;
  window_ constant int := 21600;
  extra   jsonb := '{}';
BEGIN
  IF key IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT * INTO s FROM plot.storage x WHERE x.workspace_id = ws;
  IF s.workspace_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF download_name IS NOT NULL THEN
    extra := jsonb_build_object('response-content-disposition',
                                'attachment; filename="' || replace(download_name, '"', '') || '"');
  END IF;
  IF method IN ('PUT', 'DELETE') THEN
    RETURN plot.presign(method, s.endpoint, s.region, s.bucket, s.path_style, s.access_key_id, s.secret_access_key,
                        key, 900, now(), extra);
  END IF;
  RETURN plot.presign('GET', s.endpoint, s.region, s.bucket, s.path_style, s.access_key_id, s.secret_access_key, key,
                      2 * window_, to_timestamp(floor(extract(epoch FROM now()) / window_) * window_), extra);
END $$;
COMMENT ON FUNCTION plot.sign_url(bigint, text, text, text) IS
  'A signed GET, PUT or DELETE link for a key in a workspace''s bucket, or NULL with no key or no bucket set up. For '
  'the worker and for SECURITY DEFINER functions only: members use plot.file_url, which is held to their own '
  'workspace. GET links stay the same for a few hours, so browsers can cache what they show. SECURITY DEFINER: reads '
  'the secret key.';

-- Settings shows files the bucket wouldn't let go.
CREATE OR REPLACE VIEW api.storage AS
  SELECT s.workspace_id AS id, s.endpoint, s.region, s.bucket, s.prefix, s.path_style, s.access_key_id,
         true AS has_secret, s.updated_at,
         (SELECT count(*) FROM plot.file_check f WHERE f.workspace_id = s.workspace_id AND f.error IS NOT NULL)::int
           AS files_not_removed,
         (SELECT f.error FROM plot.file_check f WHERE f.workspace_id = s.workspace_id AND f.error IS NOT NULL
           ORDER BY f.due_at DESC LIMIT 1) AS removal_error
    FROM plot.storage s
   WHERE s.workspace_id = plot.current_workspace() AND plot.can('settings');

-- Names ------------------------------------------------------------------------------------------

-- A download's file name: the label with anything but letters, digits and dots made a dash, and the key's extension.
CREATE FUNCTION plot.file_name(label text, key text) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(nullif(btrim(regexp_replace(label, '[^A-Za-z0-9.]+', '-', 'g'), '-.'), ''), 'file')
         || coalesce(substring(key FROM '\.[a-z0-9]+$'), '')
$$;

CREATE OR REPLACE FUNCTION plot.take_file_name(t plot.take) RETURNS text
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT plot.file_name(format('E%s-C%s-v%s-%s', lpad(e.number::text, 2, '0'), lpad(c.number::text, 2, '0'),
                               t.version, t.model), t.video_key)
    FROM plot.clip c JOIN plot.episode e ON e.id = c.episode_id
   WHERE c.id = t.clip_id
$$;

ALTER TABLE plot.element_image ADD COLUMN name text NOT NULL DEFAULT '';
COMMENT ON COLUMN plot.element_image.name IS
  'What people call it, e.g. "Jon 3/4 body"; its download is named after it. Left empty, it is the element''s name '
  'and a number.';

CREATE FUNCTION plot.name_image() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.name := btrim(NEW.name);
  IF NEW.name = '' THEN
    NEW.name := (SELECT el.name FROM plot.element el WHERE el.id = NEW.element_id) || ' '
                || (SELECT count(*) + 1 FROM plot.element_image i WHERE i.element_id = NEW.element_id AND i.id <> NEW.id);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER name_image BEFORE INSERT OR UPDATE OF name ON plot.element_image
  FOR EACH ROW EXECUTE FUNCTION plot.name_image();

CREATE OR REPLACE VIEW api.element_image WITH (security_invoker = true) AS
  SELECT i.id, i.element_id, (SELECT el.series_id FROM plot.element el WHERE el.id = i.element_id) AS series_id,
         i.file_key, i.prompt, i.model, i.cost, i.is_primary, i.created_at, plot.file_url(i.file_key) AS url,
         i.name, plot.file_url(i.file_key, plot.file_name(i.name, i.file_key)) AS download_url
    FROM plot.element_image i;

RESET ROLE;

-- Names for the images there are already (as postgres: row security would hide them from their owner).
UPDATE plot.element_image i SET name = el.name || ' ' || n.n
  FROM plot.element el,
       (SELECT x.id, row_number() OVER (PARTITION BY x.element_id ORDER BY x.id) AS n FROM plot.element_image x) n
 WHERE el.id = i.element_id AND n.id = i.id;
ALTER TABLE plot.element_image ADD CONSTRAINT element_image_name_set CHECK (name = btrim(name) AND name <> '');

GRANT UPDATE (name) ON plot.element_image TO partyplot_member;
GRANT SELECT, UPDATE, DELETE ON plot.file_check TO partyplot_worker;
GRANT EXECUTE ON FUNCTION plot.file_in_use(bigint, text), plot.workspaces_sharing_bucket(bigint) TO partyplot_worker;
GRANT EXECUTE ON FUNCTION plot.file_name(text, text) TO partyplot_member, partyplot_worker;

COMMIT;
