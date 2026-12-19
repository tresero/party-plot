-- The studio: series → episodes → clips, each series' library (characters, locations, props with reference images and
-- optional voice samples), and takes: one generation of one clip by one model, numbered v1, v2, ... per clip.
--
-- Generation is a queue in the database. The admin adds rows (api.create_takes, api.retry_take, plot.image_job); the
-- worker (worker/, role partyplot_worker) wakes on NOTIFY partyplot_work, claims them, calls OpenRouter with the
-- workspace's own key, saves the results to the workspace's bucket and fills in status, cost and file keys. Nothing is
-- generated unless a person with the generate permission asked for it, within their monthly limit, and never without
-- a bucket to keep the result in (plot.check_generation).

BEGIN;

SET ROLE partyplot_owner;

-- Tables -----------------------------------------------------------------------------------------

CREATE TABLE plot.series (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace ON DELETE CASCADE,
  title        text NOT NULL CONSTRAINT series_title_trimmed CHECK (title = btrim(title) AND title <> ''),
  aspect_ratio text NOT NULL DEFAULT '9:16'
               CONSTRAINT series_aspect_known CHECK (aspect_ratio IN ('9:16', '16:9', '1:1', '4:5', '3:4', '4:3', '21:9')),
  notes        text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
COMMENT ON TABLE plot.series IS 'A show. Its aspect ratio applies to every take; romance or not, any genre.';

CREATE TABLE plot.episode (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace ON DELETE CASCADE,
  series_id    bigint NOT NULL,
  number       int NOT NULL CONSTRAINT episode_number_positive CHECK (number > 0),
  title        text NOT NULL DEFAULT '',
  script       text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (series_id, number),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, series_id) REFERENCES plot.series (workspace_id, id) ON DELETE CASCADE
);
COMMENT ON COLUMN plot.episode.script IS 'The script as last imported (vertical-microdrama-script format).';

CREATE TABLE plot.clip (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace ON DELETE CASCADE,
  episode_id   bigint NOT NULL,
  number       int NOT NULL CONSTRAINT clip_number_positive CHECK (number > 0),
  title        text NOT NULL DEFAULT '',
  duration     int CONSTRAINT clip_duration_sane CHECK (duration BETWEEN 1 AND 120),
  prompt       text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (episode_id, number),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, episode_id) REFERENCES plot.episode (workspace_id, id) ON DELETE CASCADE
);
COMMENT ON TABLE plot.clip IS 'One shot of an episode, E03-C02: what the script asks for. Its takes are the attempts.';
COMMENT ON COLUMN plot.clip.duration IS 'Target seconds; each model gets the nearest length it can make.';

CREATE TABLE plot.element (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace ON DELETE CASCADE,
  series_id    bigint NOT NULL,
  kind         text NOT NULL CONSTRAINT element_kind_known CHECK (kind IN ('character', 'location', 'prop')),
  name         text NOT NULL CONSTRAINT element_name_trimmed CHECK (name = btrim(name) AND name <> ''),
  description  text NOT NULL DEFAULT '',
  voice_key    text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, series_id) REFERENCES plot.series (workspace_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX element_name_unique ON plot.element (series_id, kind, lower(name));
COMMENT ON TABLE plot.element IS 'The series library: a character, location or prop, with reference images.';
COMMENT ON COLUMN plot.element.voice_key IS 'Optional voice sample in the bucket, sent to models that take audio.';

CREATE TABLE plot.element_image (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace ON DELETE CASCADE,
  element_id   bigint NOT NULL,
  file_key     text NOT NULL,
  prompt       text,
  model        text,
  cost         numeric(12, 6),
  is_primary   boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, element_id) REFERENCES plot.element (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX ON plot.element_image (element_id);
CREATE UNIQUE INDEX element_image_one_primary ON plot.element_image (element_id) WHERE is_primary;
COMMENT ON TABLE plot.element_image IS
  'A reference image, uploaded (no model) or generated. The primary one goes first to every model.';

CREATE TABLE plot.clip_element (
  workspace_id bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace ON DELETE CASCADE,
  clip_id      bigint NOT NULL,
  element_id   bigint NOT NULL,
  PRIMARY KEY (clip_id, element_id),
  FOREIGN KEY (workspace_id, clip_id) REFERENCES plot.clip (workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, element_id) REFERENCES plot.element (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX ON plot.clip_element (element_id);
COMMENT ON TABLE plot.clip_element IS 'Who and what is in a clip: their reference images and voices go with it.';

CREATE TABLE plot.take (
  id                     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id           bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace ON DELETE CASCADE,
  clip_id                bigint NOT NULL,
  version                int NOT NULL CONSTRAINT take_version_positive CHECK (version > 0),
  model                  text NOT NULL,
  resolution             text,
  continue_from_previous boolean NOT NULL DEFAULT false,
  status                 text NOT NULL DEFAULT 'pending'
                         CONSTRAINT take_status_known
                         CHECK (status IN ('pending', 'submitting', 'in_progress', 'completed', 'failed')),
  job_id                 text,
  prompt                 text,
  params                 jsonb,
  inputs                 jsonb,
  cost                   numeric(12, 6),
  video_key              text,
  last_frame_key         text,
  error                  text,
  kept                   boolean,
  created_by             uuid DEFAULT plot.current_person() REFERENCES auth_private.users ON DELETE SET NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  finished_at            timestamptz,
  UNIQUE (clip_id, version),
  FOREIGN KEY (workspace_id, clip_id) REFERENCES plot.clip (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX take_open ON plot.take (status) WHERE status IN ('pending', 'submitting', 'in_progress');
COMMENT ON TABLE plot.take IS
  'One generation of a clip by one model. pending → submitting (the worker is sending it; never resent, so it is '
  'never paid for twice) → in_progress (OpenRouter job_id) → completed or failed. prompt, params and inputs are '
  'exactly what was sent. kept: true kept, false rejected, NULL not judged yet.';

CREATE TABLE plot.image_job (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace ON DELETE CASCADE,
  element_id   bigint NOT NULL,
  model        text NOT NULL,
  prompt       text NOT NULL CONSTRAINT image_job_prompt_set CHECK (btrim(prompt) <> ''),
  aspect_ratio text,
  n            int NOT NULL DEFAULT 1 CONSTRAINT image_job_n_small CHECK (n BETWEEN 1 AND 4),
  use_existing boolean NOT NULL DEFAULT false,
  status       text NOT NULL DEFAULT 'pending'
               CONSTRAINT image_job_status_known CHECK (status IN ('pending', 'running', 'completed', 'failed')),
  cost         numeric(12, 6),
  error        text,
  created_by   uuid DEFAULT plot.current_person() REFERENCES auth_private.users ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, element_id) REFERENCES plot.element (workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX image_job_open ON plot.image_job (status) WHERE status IN ('pending', 'running');
COMMENT ON TABLE plot.image_job IS
  'Library images to generate from text (use_existing: also send the element''s current images, for new angles of '
  'the same face). The worker adds the results to plot.element_image.';

-- Models on OpenRouter, refreshed hourly by the worker from the public model lists. Shared by every workspace.
CREATE TABLE plot.video_model (
  id         text PRIMARY KEY,
  name       text NOT NULL,
  data       jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE plot.image_model (
  id         text PRIMARY KEY,
  name       text NOT NULL,
  data       jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN plot.video_model.data IS
  'The model as GET /api/v1/videos/models describes it: durations, resolutions, frames, pricing, parameters.';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['plot.series', 'plot.episode', 'plot.clip', 'plot.element', 'plot.take', 'plot.image_job']
  LOOP
    EXECUTE format('CREATE TRIGGER touch BEFORE UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION plot.touch()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['plot.series', 'plot.episode', 'plot.clip', 'plot.element', 'plot.element_image']
  LOOP
    PERFORM plot.keep_workspace_apart(t::regclass);
  END LOOP;
  -- Who is in a clip is part of editing it, so unlinking needs edit, not delete.
  PERFORM plot.keep_workspace_apart('plot.clip_element', remove => 'edit');
  -- Takes and library images cost money to make.
  PERFORM plot.keep_workspace_apart('plot.take', make => 'generate');
  PERFORM plot.keep_workspace_apart('plot.image_job', make => 'generate');
END $$;
-- A clip with no takes yet is only script: editing may remove it (a revised script that cuts it, api.import_script).
CREATE POLICY remove_untaken ON plot.clip FOR DELETE
  USING (workspace_id = plot.current_workspace() AND (SELECT plot.can('edit'))
         AND NOT EXISTS (SELECT FROM plot.take t WHERE t.clip_id = clip.id));

-- Takes and image jobs are made by the functions below and changed by the worker; a member only judges a take.
REVOKE INSERT, UPDATE ON plot.take FROM partyplot_member;
GRANT INSERT (clip_id, version, model, resolution, continue_from_previous) ON plot.take TO partyplot_member;
GRANT UPDATE (kept) ON plot.take TO partyplot_member;
REVOKE INSERT, UPDATE ON plot.image_job FROM partyplot_member;
GRANT INSERT (element_id, model, prompt, aspect_ratio, n, use_existing) ON plot.image_job TO partyplot_member;
-- Library images come from uploads or the worker; only which one is primary changes afterwards.
REVOKE UPDATE ON plot.element_image FROM partyplot_member;
GRANT UPDATE (is_primary) ON plot.element_image TO partyplot_member;

GRANT UPDATE ON plot.take, plot.image_job TO partyplot_worker;
GRANT INSERT ON plot.element_image TO partyplot_worker;
GRANT SELECT ON plot.video_model, plot.image_model TO partyplot_member;
GRANT SELECT, INSERT, UPDATE, DELETE ON plot.video_model, plot.image_model TO partyplot_worker;

-- The first image of an element is its primary one.
CREATE FUNCTION plot.first_image_is_primary() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM plot.element_image i WHERE i.element_id = NEW.element_id AND i.is_primary) THEN
    NEW.is_primary := true;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER first_is_primary BEFORE INSERT ON plot.element_image
  FOR EACH ROW EXECUTE FUNCTION plot.first_image_is_primary();

-- What a person has spent on generations in a workspace this calendar month (UTC): takes and library images they asked
-- for, as OpenRouter charged them.
CREATE FUNCTION plot.spent_this_month(ws bigint, person uuid) RETURNS numeric
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(sum(x.cost), 0) FROM (
    SELECT t.cost FROM plot.take t
     WHERE t.workspace_id = ws AND t.created_by = person AND t.created_at >= date_trunc('month', now(), 'UTC')
    UNION ALL
    SELECT j.cost FROM plot.image_job j
     WHERE j.workspace_id = ws AND j.created_by = person AND j.created_at >= date_trunc('month', now(), 'UTC')) x
$$;

-- Before anything is queued for the worker: the person may generate and is under their monthly limit, and the
-- workspace has a bucket for the result and an OpenRouter key to pay with. The limit counts what has been charged, so
-- the generations queued in one go when the limit is reached can still finish.
CREATE FUNCTION plot.check_generation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  lim   numeric := (SELECT m.monthly_limit FROM plot.member m
                     WHERE m.workspace_id = plot.current_workspace() AND m.user_id = plot.current_person());
  spent numeric;
BEGIN
  PERFORM plot.require('generate');
  IF NOT plot.has_storage() THEN
    RAISE EXCEPTION 'This workspace has no storage yet: someone with the settings permission sets it up under Settings'
      USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT plot.has_openrouter_key() THEN
    RAISE EXCEPTION 'This workspace has no OpenRouter key yet: someone with the settings permission adds it under Settings'
      USING ERRCODE = 'no_data_found';
  END IF;
  IF lim IS NOT NULL THEN
    spent := plot.spent_this_month(plot.current_workspace(), plot.current_person());
    IF spent >= lim THEN
      RAISE EXCEPTION 'You have reached your monthly limit: $% of $% spent', round(spent, 2), lim
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
COMMENT ON FUNCTION plot.check_generation() IS
  'BEFORE INSERT on take and image_job. SECURITY DEFINER: reads whether the workspace''s bucket and key are set.';
CREATE TRIGGER check_generation BEFORE INSERT ON plot.take FOR EACH ROW EXECUTE FUNCTION plot.check_generation();
CREATE TRIGGER check_generation BEFORE INSERT ON plot.image_job FOR EACH ROW EXECUTE FUNCTION plot.check_generation();

-- Wakes the worker.
CREATE FUNCTION plot.notify_work() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM pg_notify('partyplot_work', TG_TABLE_NAME);
  RETURN NULL;
END $$;
CREATE TRIGGER notify_work AFTER INSERT ON plot.take FOR EACH STATEMENT EXECUTE FUNCTION plot.notify_work();
CREATE TRIGGER notify_work AFTER INSERT ON plot.image_job FOR EACH STATEMENT EXECUTE FUNCTION plot.notify_work();

-- How a take's file is called when it is downloaded: E03-C02-v4-alibaba-happywan.mp4
CREATE FUNCTION plot.take_file_name(t plot.take) RETURNS text
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT format('E%s-C%s-v%s-%s.mp4', lpad(e.number::text, 2, '0'), lpad(c.number::text, 2, '0'), t.version,
                regexp_replace(t.model, '[^A-Za-z0-9.]+', '-', 'g'))
    FROM plot.clip c JOIN plot.episode e ON e.id = c.episode_id
   WHERE c.id = t.clip_id
$$;

-- Views ------------------------------------------------------------------------------------------
-- Counted columns are read-only; the plain ones can be changed through the view.

CREATE VIEW api.series WITH (security_invoker = true) AS
  SELECT s.id, s.title, s.aspect_ratio, s.notes, s.created_at, s.updated_at,
         (SELECT count(*) FROM plot.episode e WHERE e.series_id = s.id)::int AS episodes,
         (SELECT coalesce(sum(t.cost), 0) FROM plot.take t
            JOIN plot.clip c ON c.id = t.clip_id JOIN plot.episode e ON e.id = c.episode_id
           WHERE e.series_id = s.id) AS spent
    FROM plot.series s;

CREATE VIEW api.episode WITH (security_invoker = true) AS
  SELECT e.id, e.series_id, e.number, e.title, e.script, e.created_at, e.updated_at,
         (SELECT count(*) FROM plot.clip c WHERE c.episode_id = e.id)::int AS clips,
         (SELECT count(DISTINCT c.id) FROM plot.clip c JOIN plot.take t ON t.clip_id = c.id
           WHERE c.episode_id = e.id AND t.kept)::int AS clips_kept,
         (SELECT coalesce(sum(t.cost), 0) FROM plot.clip c JOIN plot.take t ON t.clip_id = c.id
           WHERE c.episode_id = e.id) AS spent
    FROM plot.episode e;

CREATE VIEW api.clip WITH (security_invoker = true) AS
  SELECT c.id, c.episode_id, c.number, c.title, c.duration, c.prompt, c.created_at, c.updated_at,
         ARRAY(SELECT ce.element_id FROM plot.clip_element ce WHERE ce.clip_id = c.id ORDER BY ce.element_id)
           AS element_ids,
         (SELECT count(*) FROM plot.take t WHERE t.clip_id = c.id)::int AS takes,
         (SELECT t.id FROM plot.take t WHERE t.clip_id = c.id AND t.kept ORDER BY t.version DESC LIMIT 1)
           AS kept_take_id
    FROM plot.clip c;

CREATE VIEW api.element WITH (security_invoker = true) AS
  SELECT el.id, el.series_id, el.kind, el.name, el.description, el.voice_key, el.created_at, el.updated_at,
         plot.file_url(el.voice_key) AS voice_url,
         (SELECT plot.file_url(i.file_key) FROM plot.element_image i WHERE i.element_id = el.id AND i.is_primary)
           AS image_url,
         (SELECT count(*) FROM plot.element_image i WHERE i.element_id = el.id)::int AS images
    FROM plot.element el;

CREATE VIEW api.element_image WITH (security_invoker = true) AS
  SELECT i.id, i.element_id, (SELECT el.series_id FROM plot.element el WHERE el.id = i.element_id) AS series_id,
         i.file_key, i.prompt, i.model, i.cost, i.is_primary, i.created_at, plot.file_url(i.file_key) AS url
    FROM plot.element_image i;

CREATE VIEW api.clip_element WITH (security_invoker = true) AS
  SELECT ce.clip_id, ce.element_id FROM plot.clip_element ce;

CREATE VIEW api.take WITH (security_invoker = true) AS
  SELECT t.id, t.clip_id, (SELECT c.episode_id FROM plot.clip c WHERE c.id = t.clip_id) AS episode_id,
         t.version, t.model, t.resolution, t.continue_from_previous, t.status, t.job_id, t.prompt, t.params,
         t.inputs, t.cost, t.error, t.kept, t.video_key, t.created_by, t.created_at, t.updated_at, t.finished_at,
         plot.file_url(t.video_key) AS video_url,
         plot.file_url(t.video_key, plot.take_file_name(t)) AS download_url,
         plot.file_url(t.last_frame_key) AS last_frame_url
    FROM plot.take t;

CREATE VIEW api.image_job WITH (security_invoker = true) AS
  SELECT j.id, j.element_id, (SELECT el.series_id FROM plot.element el WHERE el.id = j.element_id) AS series_id,
         j.model, j.prompt, j.aspect_ratio, j.n, j.use_existing, j.status, j.cost, j.error, j.created_by, j.created_at,
         j.updated_at
    FROM plot.image_job j;

CREATE VIEW api.video_model WITH (security_invoker = true) AS
  SELECT m.id, m.name, m.data, m.updated_at FROM plot.video_model m;
CREATE VIEW api.image_model WITH (security_invoker = true) AS
  SELECT m.id, m.name, m.data, m.updated_at FROM plot.image_model m;

-- What a kept clip really costs, per series and model: every take paid for, divided by the takes kept.
CREATE VIEW api.model_stats WITH (security_invoker = true) AS
  SELECT e.series_id || ' ' || t.model AS id, e.series_id, t.model, count(*)::int AS takes, (count(*) FILTER (WHERE t.kept))::int AS kept,
         coalesce(sum(t.cost), 0) AS spent,
         round(sum(t.cost) / nullif(count(*) FILTER (WHERE t.kept), 0), 4) AS cost_per_kept
    FROM plot.take t JOIN plot.clip c ON c.id = t.clip_id JOIN plot.episode e ON e.id = c.episode_id
   WHERE t.status IN ('completed', 'failed')
   GROUP BY e.series_id, t.model;

-- What each person may do through these is decided by row security on the tables (plot.keep_workspace_apart).
GRANT SELECT, INSERT, UPDATE, DELETE ON api.series, api.episode, api.clip, api.element TO partyplot_member;
GRANT SELECT, DELETE ON api.element_image, api.take, api.image_job TO partyplot_member;
GRANT SELECT ON api.video_model, api.image_model, api.model_stats TO partyplot_member;
GRANT SELECT, INSERT, DELETE ON api.clip_element TO partyplot_member;
GRANT INSERT ON api.image_job TO partyplot_member;
GRANT UPDATE ON api.take, api.element_image TO partyplot_member;

-- Functions --------------------------------------------------------------------------------------

-- New takes of a clip, one per pick: [{"model": "alibaba/happywan", "resolution": "720p"}, ...], at most 3.
CREATE FUNCTION api.create_takes(clip_id bigint, picks jsonb, continue_from_previous boolean DEFAULT false)
RETURNS SETOF api.take
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  c    plot.clip;
  next int;
  ids  bigint[] := '{}';
  p    jsonb;
  id_  bigint;
BEGIN
  SELECT * INTO c FROM plot.clip x WHERE x.id = create_takes.clip_id;
  IF c.id IS NULL THEN
    RAISE EXCEPTION 'There is no such clip' USING ERRCODE = 'no_data_found';
  END IF;
  -- One numbering at a time per clip. Not a row lock: that would need the edit permission, not just generate.
  PERFORM pg_advisory_xact_lock(c.id);  -- the only advisory lock in this database
  IF jsonb_typeof(picks) <> 'array' OR jsonb_array_length(picks) NOT BETWEEN 1 AND 3 THEN
    RAISE EXCEPTION 'Pick one to three models' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF btrim(c.prompt) = '' THEN
    RAISE EXCEPTION 'Write the clip''s prompt first' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF continue_from_previous AND NOT EXISTS (
       SELECT FROM plot.clip prev JOIN plot.take t ON t.clip_id = prev.id
        WHERE prev.episode_id = c.episode_id AND prev.number = c.number - 1 AND t.status = 'completed') THEN
    RAISE EXCEPTION 'Clip % has no finished take to continue from', c.number - 1
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT coalesce(max(t.version), 0) + 1 INTO next FROM plot.take t WHERE t.clip_id = c.id;
  FOR p IN SELECT * FROM jsonb_array_elements(picks) LOOP
    IF NOT EXISTS (SELECT FROM plot.video_model m WHERE m.id = p ->> 'model') THEN
      RAISE EXCEPTION 'OpenRouter has no video model %', p ->> 'model' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    INSERT INTO plot.take (clip_id, version, model, resolution, continue_from_previous)
    VALUES (c.id, next, p ->> 'model', nullif(p ->> 'resolution', ''), create_takes.continue_from_previous)
    RETURNING id INTO id_;
    ids := ids || id_;
    next := next + 1;
  END LOOP;
  RETURN QUERY SELECT * FROM api.take t WHERE t.id = ANY (ids) ORDER BY t.version;
END $$;
COMMENT ON FUNCTION api.create_takes(bigint, jsonb, boolean) IS
  'Queues a take of the clip for each picked model (one to three), numbered after its last take. Each one is paid for '
  'when the worker sends it; plot.check_generation decides whether it may be queued at all. continue_from_previous: start from the last frame of the previous clip''s kept take (or '
  'its newest finished one).';

CREATE FUNCTION api.retry_take(take_id bigint) RETURNS SETOF api.take
LANGUAGE sql
SET search_path = pg_catalog, public
AS $$
  SELECT * FROM api.create_takes(
    (SELECT t.clip_id FROM plot.take t WHERE t.id = take_id),
    (SELECT jsonb_build_array(jsonb_build_object('model', t.model, 'resolution', t.resolution))
       FROM plot.take t WHERE t.id = take_id),
    (SELECT t.continue_from_previous FROM plot.take t WHERE t.id = take_id))
$$;
COMMENT ON FUNCTION api.retry_take(bigint) IS 'The same model and settings again, as the clip''s next version.';

CREATE FUNCTION api.set_clip_elements(clip_id bigint, element_ids bigint[]) RETURNS void
LANGUAGE sql
SET search_path = pg_catalog, public
AS $$
  DELETE FROM plot.clip_element ce WHERE ce.clip_id = $1 AND ce.element_id <> ALL ($2);
  INSERT INTO plot.clip_element (clip_id, element_id) SELECT $1, unnest($2) ON CONFLICT DO NOTHING;
$$;
COMMENT ON FUNCTION api.set_clip_elements(bigint, bigint[]) IS 'Who and what is in a clip, replacing the list.';

CREATE FUNCTION api.set_primary_image(image_id bigint) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  el bigint := (SELECT i.element_id FROM plot.element_image i WHERE i.id = image_id);
BEGIN
  IF el IS NULL THEN
    RAISE EXCEPTION 'There is no such image' USING ERRCODE = 'no_data_found';
  END IF;
  UPDATE plot.element_image i SET is_primary = false WHERE i.element_id = el AND i.is_primary;
  UPDATE plot.element_image i SET is_primary = true WHERE i.id = image_id;
END $$;

CREATE FUNCTION api.set_voice(element_id bigint, voice_key text) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF voice_key IS NOT NULL AND voice_key !~ '^([A-Za-z0-9._-]+/)*audio/[0-9a-f]{64}\.[a-z0-9]+$' THEN
    RAISE EXCEPTION 'Upload the voice sample first (api.upload_url)' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE plot.element el SET voice_key = set_voice.voice_key WHERE el.id = set_voice.element_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'There is no such element' USING ERRCODE = 'no_data_found';
  END IF;
END $$;

-- An uploaded reference image: the browser has put it in the bucket with api.upload_url.
CREATE FUNCTION api.add_element_image(element_id bigint, file_key text) RETURNS SETOF api.element_image
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  id_ bigint;
BEGIN
  IF file_key !~ '^([A-Za-z0-9._-]+/)*images/[0-9a-f]{64}\.(png|jpg|webp)$' THEN
    RAISE EXCEPTION 'Upload the image first (api.upload_url)' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO plot.element_image (element_id, file_key) VALUES (add_element_image.element_id, add_element_image.file_key)
  RETURNING id INTO id_;
  RETURN QUERY SELECT * FROM api.element_image i WHERE i.id = id_;
END $$;

-- A script, parsed in the browser (admin/src/script/parse.ts), into a series: the episode, its cast and locations in
-- the library, and its clips with who is in them. Importing a revised draft updates the clips in place and keeps
-- their takes and the library's images; clips cut from the draft go, unless they already have takes.
--   episode: {"number": 3, "title": "...", "script": "...", "cast": [{"name", "description"}],
--             "clips": [{"number", "title", "duration", "prompt", "characters": ["Marta"],
--                        "location": {"name", "description"} | null}]}
CREATE FUNCTION api.import_script(series_id bigint, episode jsonb) RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  ep     bigint;
  cl     bigint;
  c      jsonb;
  chars  jsonb := '{}';
  ids    bigint[];
  loc    bigint;
BEGIN
  IF NOT EXISTS (SELECT FROM plot.series s WHERE s.id = import_script.series_id) THEN
    RAISE EXCEPTION 'There is no such series' USING ERRCODE = 'no_data_found';
  END IF;
  IF coalesce(jsonb_array_length(episode -> 'clips'), 0) = 0 THEN
    RAISE EXCEPTION 'The script has no clips' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO plot.episode (series_id, number, title, script)
  VALUES (import_script.series_id, (episode ->> 'number')::int, coalesce(episode ->> 'title', ''),
          coalesce(episode ->> 'script', ''))
  ON CONFLICT (series_id, number) DO UPDATE SET title = excluded.title, script = excluded.script
  RETURNING id INTO ep;

  FOR c IN SELECT * FROM jsonb_array_elements(coalesce(episode -> 'cast', '[]')) LOOP
    chars := chars || jsonb_build_object(lower(c ->> 'name'),
      plot.upsert_element(import_script.series_id, 'character', c ->> 'name', coalesce(c ->> 'description', '')));
  END LOOP;

  FOR c IN SELECT * FROM jsonb_array_elements(episode -> 'clips') LOOP
    INSERT INTO plot.clip (episode_id, number, title, duration, prompt)
    VALUES (ep, (c ->> 'number')::int, coalesce(c ->> 'title', ''), (c ->> 'duration')::int,
            coalesce(c ->> 'prompt', ''))
    ON CONFLICT (episode_id, number) DO UPDATE
      SET title = excluded.title, duration = excluded.duration, prompt = excluded.prompt
    RETURNING id INTO cl;
    SELECT coalesce(array_agg((chars ->> lower(n))::bigint), '{}') INTO ids
      FROM jsonb_array_elements_text(coalesce(c -> 'characters', '[]')) n
     WHERE chars ? lower(n);
    IF jsonb_typeof(c -> 'location') = 'object' THEN
      loc := plot.upsert_element(import_script.series_id, 'location', c -> 'location' ->> 'name',
                                 coalesce(c -> 'location' ->> 'description', ''));
      ids := ids || loc;
    END IF;
    INSERT INTO plot.clip_element (clip_id, element_id) SELECT cl, unnest(ids) ON CONFLICT DO NOTHING;
  END LOOP;

  DELETE FROM plot.clip x
   WHERE x.episode_id = ep
     AND x.number <> ALL (SELECT (j ->> 'number')::int FROM jsonb_array_elements(episode -> 'clips') j)
     AND NOT EXISTS (SELECT FROM plot.take t WHERE t.clip_id = x.id);
  RETURN ep;
END $$;
COMMENT ON FUNCTION api.import_script(bigint, jsonb) IS
  'Imports a parsed script into a series and returns the episode id (edit permission).';

CREATE FUNCTION plot.upsert_element(series_id bigint, kind text, name text, description text) RETURNS bigint
LANGUAGE sql
SET search_path = pg_catalog, public
AS $$
  INSERT INTO plot.element (series_id, kind, name, description)
  VALUES ($1, $2, btrim($3), $4)
  ON CONFLICT (series_id, kind, lower(name)) DO UPDATE
    SET description = CASE WHEN plot.element.description = '' THEN excluded.description
                           ELSE plot.element.description END
  RETURNING id
$$;
COMMENT ON FUNCTION plot.upsert_element(bigint, text, text, text) IS
  'A library element by name, added if new. A description written in the library is never overwritten by an import.';

RESET ROLE;

GRANT EXECUTE ON FUNCTION plot.take_file_name(plot.take), plot.spent_this_month(bigint, uuid)
  TO partyplot_member, partyplot_worker;
GRANT EXECUTE ON FUNCTION plot.upsert_element(bigint, text, text, text) TO partyplot_member;
GRANT EXECUTE ON FUNCTION api.create_takes(bigint, jsonb, boolean), api.retry_take(bigint),
  api.set_clip_elements(bigint, bigint[]), api.set_primary_image(bigint), api.set_voice(bigint, text),
  api.add_element_image(bigint, text), api.import_script(bigint, jsonb)
  TO partyplot_member;

COMMIT;
