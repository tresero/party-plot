-- A workspace's own accounts elsewhere: its S3-compatible bucket (AWS S3, Cloudflare R2, Backblaze B2, Hetzner Object
-- Storage, ...) and its OpenRouter key, which pays for its generations. Nothing is stored on the server, and no
-- workspace spends another's money.
--
-- Files are named by what is in them: <prefix><kind>/<sha256>.<ext>, so the same file is stored once however often
-- it is used. Readable names (E03-C02-v4-happywan.mp4) are given only when a file is downloaded.
--
-- Secrets never leave the database: no view shows them (api.storage and api.workspace only say whether one is set),
-- and they are written only through api.set_storage and api.set_openrouter_key, by members with the settings
-- permission. Links are signed here (AWS Signature V4, query string): the browser uploads
-- straight to the bucket with a link from api.upload_url and plays files through the signed links in the views; the
-- worker signs links for OpenRouter (reference images, voices, last frames) and for saving finished takes.

BEGIN;

SET ROLE partyplot_owner;

CREATE TABLE plot.storage (
  workspace_id      bigint PRIMARY KEY DEFAULT plot.current_workspace() REFERENCES plot.workspace ON DELETE CASCADE,
  endpoint          text NOT NULL
                    CONSTRAINT storage_endpoint_url CHECK (endpoint ~ '^https?://[A-Za-z0-9.-]+(:[0-9]+)?$'),
  region            text NOT NULL DEFAULT 'us-east-1' CONSTRAINT storage_region_set CHECK (region ~ '^[a-z0-9-]+$'),
  bucket            text NOT NULL CONSTRAINT storage_bucket_name CHECK (bucket ~ '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$'),
  prefix            text NOT NULL DEFAULT ''
                    CONSTRAINT storage_prefix_clean CHECK (prefix = '' OR prefix ~ '^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*/$'),
  path_style        boolean NOT NULL DEFAULT false,
  access_key_id     text NOT NULL CONSTRAINT storage_key_id_set CHECK (access_key_id <> ''),
  secret_access_key text NOT NULL CONSTRAINT storage_secret_set CHECK (secret_access_key <> ''),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE plot.storage IS
  'A workspace''s bucket. endpoint is scheme and host only (https://s3.us-east-1.amazonaws.com); path_style puts the '
  'bucket in the path (https://host/bucket/key) instead of the host name (https://bucket.host/key): needed for most '
  'non-AWS stores and for local development. No app role can read this table: see api.storage and plot.sign_url.';
CREATE TRIGGER touch BEFORE UPDATE ON plot.storage FOR EACH ROW EXECUTE FUNCTION plot.touch();
-- No grants to any app role and no row security: only functions owned by partyplot_owner read it, each held to one
-- workspace (the signed-in one, or the one the worker names). The same goes for plot.openrouter_key.

CREATE TABLE plot.openrouter_key (
  workspace_id bigint PRIMARY KEY DEFAULT plot.current_workspace() REFERENCES plot.workspace ON DELETE CASCADE,
  api_key      text NOT NULL CONSTRAINT openrouter_key_set CHECK (api_key ~ '^\S{20,}$'),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE plot.openrouter_key IS 'The OpenRouter key a workspace''s generations are paid from.';
CREATE TRIGGER touch BEFORE UPDATE ON plot.openrouter_key FOR EACH ROW EXECUTE FUNCTION plot.touch();

CREATE FUNCTION plot.openrouter_key_for(ws bigint) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$ SELECT k.api_key FROM plot.openrouter_key k WHERE k.workspace_id = ws $$;
COMMENT ON FUNCTION plot.openrouter_key_for(bigint) IS
  'For the worker only: the key to send a workspace''s generation with. SECURITY DEFINER: reads the key.';

-- Whether the signed-in workspace has each of them (for views and checks; the tables are closed to app roles).
CREATE FUNCTION plot.has_storage() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$ SELECT EXISTS (SELECT FROM plot.storage s WHERE s.workspace_id = plot.current_workspace()) $$;
CREATE FUNCTION plot.has_openrouter_key() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$ SELECT EXISTS (SELECT FROM plot.openrouter_key k WHERE k.workspace_id = plot.current_workspace()) $$;

-- Percent-encoding the way Signature V4 wants it: everything but A-Z a-z 0-9 - . _ ~ (and / in a path).
CREATE FUNCTION plot.uri_encode(s text, keep_slash boolean DEFAULT false) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT
SET search_path = pg_catalog
AS $$
DECLARE
  b   bytea := convert_to(s, 'UTF8');
  out text := '';
  c   int;
BEGIN
  FOR i IN 0 .. length(b) - 1 LOOP
    c := get_byte(b, i);
    IF (c BETWEEN 48 AND 57) OR (c BETWEEN 65 AND 90) OR (c BETWEEN 97 AND 122) OR c IN (45, 46, 95, 126)
       OR (keep_slash AND c = 47) THEN
      out := out || chr(c);
    ELSE
      out := out || '%' || upper(lpad(to_hex(c), 2, '0'));
    END IF;
  END LOOP;
  RETURN out;
END $$;

-- A presigned link (AWS Signature V4 in the query string, payload unsigned) for one object. Pure: everything comes in
-- as arguments, so it can be checked against AWS's published example (db/tests/004-storage.sql).
CREATE FUNCTION plot.presign(
  method text, endpoint text, region text, bucket text, path_style boolean,
  access_key_id text, secret_access_key text, key text,
  expires_in int, signed_at timestamptz, extra_query jsonb DEFAULT '{}'
) RETURNS text
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  scheme   text := split_part(endpoint, '://', 1);
  hostport text := split_part(endpoint, '://', 2);
  host     text;
  path     text;
  amz_date text := to_char(signed_at AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISS"Z"');
  day      text := to_char(signed_at AT TIME ZONE 'UTC', 'YYYYMMDD');
  scope    text;
  params   jsonb;
  query    text;
  canon    text;
  to_sign  text;
  k        bytea;
BEGIN
  IF expires_in NOT BETWEEN 1 AND 604800 THEN
    RAISE EXCEPTION 'A signed link lasts between 1 second and 7 days';
  END IF;
  IF path_style THEN
    host := hostport;
    path := '/' || bucket || '/' || plot.uri_encode(key, true);
  ELSE
    host := bucket || '.' || hostport;
    path := '/' || plot.uri_encode(key, true);
  END IF;
  scope := day || '/' || region || '/s3/aws4_request';
  params := extra_query || jsonb_build_object(
    'X-Amz-Algorithm', 'AWS4-HMAC-SHA256',
    'X-Amz-Credential', access_key_id || '/' || scope,
    'X-Amz-Date', amz_date,
    'X-Amz-Expires', expires_in::text,
    'X-Amz-SignedHeaders', 'host');
  SELECT string_agg(plot.uri_encode(p.key) || '=' || plot.uri_encode(p.value), '&' ORDER BY plot.uri_encode(p.key) COLLATE "C")
    INTO query FROM jsonb_each_text(params) p;
  canon := method || E'\n' || path || E'\n' || query || E'\n' || 'host:' || host || E'\n' || E'\n' || 'host'
           || E'\n' || 'UNSIGNED-PAYLOAD';
  to_sign := 'AWS4-HMAC-SHA256' || E'\n' || amz_date || E'\n' || scope || E'\n'
             || encode(digest(convert_to(canon, 'UTF8'), 'sha256'), 'hex');
  k := hmac(convert_to(day, 'UTF8'), convert_to('AWS4' || secret_access_key, 'UTF8'), 'sha256');
  k := hmac(convert_to(region, 'UTF8'), k, 'sha256');
  k := hmac(convert_to('s3', 'UTF8'), k, 'sha256');
  k := hmac(convert_to('aws4_request', 'UTF8'), k, 'sha256');
  RETURN scheme || '://' || host || path || '?' || query || '&X-Amz-Signature='
         || encode(hmac(convert_to(to_sign, 'UTF8'), k, 'sha256'), 'hex');
END $$;
COMMENT ON FUNCTION plot.presign(text, text, text, text, boolean, text, text, text, int, timestamptz, jsonb) IS
  'AWS Signature V4 presigned link (host header signed, payload unsigned). Pure; plot.sign_url supplies the bucket.';

-- A signed link for a workspace's file. Downloads (GET) are signed for a fixed 6-hour window and last 12 hours, so the
-- same file keeps the same link for hours and the browser can cache it; uploads (PUT) last 15 minutes from now.
-- download_name makes the browser save the file under that name.
CREATE FUNCTION plot.sign_url(ws bigint, method text, key text, download_name text DEFAULT NULL) RETURNS text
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
  IF method = 'PUT' THEN
    RETURN plot.presign('PUT', s.endpoint, s.region, s.bucket, s.path_style, s.access_key_id, s.secret_access_key,
                        key, 900, now(), extra);
  END IF;
  RETURN plot.presign('GET', s.endpoint, s.region, s.bucket, s.path_style, s.access_key_id, s.secret_access_key, key,
                      2 * window_, to_timestamp(floor(extract(epoch FROM now()) / window_) * window_), extra);
END $$;
COMMENT ON FUNCTION plot.sign_url(bigint, text, text, text) IS
  'A signed GET or PUT link for a key in a workspace''s bucket, or NULL with no key or no bucket set up. For the worker '
  'and for SECURITY DEFINER functions only: members use plot.file_url, which is held to their own workspace. '
  'SECURITY DEFINER: reads the secret key.';

-- For views: a download link for a file in the signed-in workspace.
CREATE FUNCTION plot.file_url(key text, download_name text DEFAULT NULL) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$ SELECT plot.sign_url(plot.current_workspace(), 'GET', key, download_name) $$;

-- Where a new file of this type goes.
CREATE FUNCTION plot.file_key(ws bigint, sha256 text, content_type text) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  ext  text;
  kind text;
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
  RETURN coalesce((SELECT s.prefix FROM plot.storage s WHERE s.workspace_id = ws), '') || kind || '/' || sha256 || '.' || ext;
END $$;

-- For the admin ----------------------------------------------------------------------------------

-- Not security_invoker on purpose: plot.storage is closed to app roles. Shows the signed-in workspace's bucket, never
-- the secret, to members with the settings permission.
CREATE VIEW api.storage AS
  SELECT s.workspace_id AS id, s.endpoint, s.region, s.bucket, s.prefix, s.path_style, s.access_key_id,
         true AS has_secret, s.updated_at
    FROM plot.storage s
   WHERE s.workspace_id = plot.current_workspace() AND plot.can('settings');
COMMENT ON VIEW api.storage IS 'The signed-in workspace''s bucket, without its secret key (settings permission).';

CREATE FUNCTION api.set_storage(endpoint text, bucket text, access_key_id text, secret_access_key text DEFAULT NULL,
                                region text DEFAULT 'us-east-1', prefix text DEFAULT '', path_style boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  ws bigint := plot.current_workspace();
BEGIN
  PERFORM plot.require('settings');
  IF nullif(secret_access_key, '') IS NULL THEN
    UPDATE plot.storage s
       SET endpoint = rtrim(set_storage.endpoint, '/'), bucket = set_storage.bucket,
           access_key_id = set_storage.access_key_id, region = set_storage.region, prefix = set_storage.prefix,
           path_style = set_storage.path_style
     WHERE s.workspace_id = ws;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Enter the secret key' USING ERRCODE = 'not_null_violation';
    END IF;
    RETURN;
  END IF;
  INSERT INTO plot.storage (workspace_id, endpoint, bucket, access_key_id, secret_access_key, region, prefix, path_style)
  VALUES (ws, rtrim(set_storage.endpoint, '/'), set_storage.bucket, set_storage.access_key_id,
          set_storage.secret_access_key, set_storage.region, set_storage.prefix, set_storage.path_style)
  ON CONFLICT (workspace_id) DO UPDATE
    SET endpoint = excluded.endpoint, bucket = excluded.bucket, access_key_id = excluded.access_key_id,
        secret_access_key = excluded.secret_access_key, region = excluded.region, prefix = excluded.prefix,
        path_style = excluded.path_style;
END $$;
COMMENT ON FUNCTION api.set_storage(text, text, text, text, text, text, boolean) IS
  'Sets the signed-in workspace''s bucket (settings permission). Leave secret_access_key empty to keep the saved one. '
  'Returns nothing, so the secret is never sent back. SECURITY DEFINER: writes plot.storage.';

CREATE FUNCTION api.set_openrouter_key(api_key text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM plot.require('settings');
  IF nullif(btrim(api_key), '') IS NULL THEN
    DELETE FROM plot.openrouter_key k WHERE k.workspace_id = plot.current_workspace();
    RETURN;
  END IF;
  INSERT INTO plot.openrouter_key (workspace_id, api_key) VALUES (plot.current_workspace(), btrim(api_key))
  ON CONFLICT (workspace_id) DO UPDATE SET api_key = excluded.api_key;
END $$;
COMMENT ON FUNCTION api.set_openrouter_key(text) IS
  'Sets the signed-in workspace''s OpenRouter key (settings permission); empty removes it, which stops generating. '
  'Returns nothing, so the key is never sent back. SECURITY DEFINER: writes plot.openrouter_key.';

CREATE FUNCTION api.upload_url(sha256 text, content_type text) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  ws  bigint := plot.current_workspace();
  key text;
  url text;
BEGIN
  PERFORM plot.require('edit');
  key := plot.file_key(ws, sha256, content_type);
  url := plot.sign_url(ws, 'PUT', key);
  IF url IS NULL THEN
    RAISE EXCEPTION 'This workspace has no storage yet: someone with the settings permission sets it up under Settings'
      USING ERRCODE = 'no_data_found';
  END IF;
  RETURN json_build_object('key', key, 'url', url);
END $$;
COMMENT ON FUNCTION api.upload_url(text, text) IS
  'Where the browser uploads a file (edit permission): its key (named by its SHA-256) and a 15-minute signed PUT link. The browser '
  'computes the SHA-256 first. SECURITY DEFINER: signs with the workspace''s secret key.';

RESET ROLE;

GRANT EXECUTE ON FUNCTION plot.uri_encode(text, boolean),
  plot.presign(text, text, text, text, boolean, text, text, text, int, timestamptz, jsonb)
  TO partyplot_member, partyplot_worker;
GRANT EXECUTE ON FUNCTION plot.file_key(bigint, text, text), plot.sign_url(bigint, text, text, text),
  plot.openrouter_key_for(bigint) TO partyplot_worker;
GRANT EXECUTE ON FUNCTION plot.file_url(text, text), plot.has_storage(), plot.has_openrouter_key(),
  api.upload_url(text, text), api.set_storage(text, text, text, text, text, text, boolean), api.set_openrouter_key(text)
  TO partyplot_member;
GRANT SELECT ON api.storage TO partyplot_member;

COMMIT;
