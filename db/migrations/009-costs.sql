-- What things cost and where data goes. Each take and image job keeps the estimate shown when it was queued next to
-- what OpenRouter really charged (cost): the cost its answer carries or, when it carries none, what OpenRouter's
-- generation record says (generation_id), which the worker looks up afterwards. A library image shows its share of
-- its job's. api.model_cost is what this workspace has really paid per second of
-- video or per image, model by model, for models priced in ways that can't be told in advance (by tokens).
--
-- Training: models are marked, never refused. Every request first asks OpenRouter for hosts that don't train on what
-- they're sent (data_collection "deny"); when a model has none, OpenRouter refuses before anything is made, the worker
-- marks the model (trains: true) and sends it again allowing them. A request one took marks it false.

BEGIN;

SET ROLE partyplot_owner;

-- Training --------------------------------------------------------------------------------------

ALTER TABLE plot.video_model ADD COLUMN trains boolean;
ALTER TABLE plot.image_model ADD COLUMN trains boolean;
COMMENT ON COLUMN plot.video_model.trains IS
  'true: every host OpenRouter has for it may train on what it is sent (it refused a request that denied that); '
  'false: a host that doesn''t took one; NULL: not used yet. Kept when the hourly refresh replaces data.';
COMMENT ON COLUMN plot.image_model.trains IS 'As plot.video_model.trains.';

-- Estimates -------------------------------------------------------------------------------------

ALTER TABLE plot.take ADD COLUMN estimate numeric(12, 6), ADD COLUMN generation_id text;
ALTER TABLE plot.image_job ADD COLUMN estimate numeric(12, 6), ADD COLUMN generation_id text;
COMMENT ON COLUMN plot.take.estimate IS 'What the take was expected to cost when it was queued; cost is what it did.';
COMMENT ON COLUMN plot.image_job.estimate IS 'What the job (all n images) was expected to cost when it was queued.';
COMMENT ON COLUMN plot.take.generation_id IS 'OpenRouter''s id for it, to look its cost up when the answer had none.';
COMMENT ON COLUMN plot.image_job.generation_id IS 'As plot.take.generation_id.';

ALTER TABLE plot.element_image ADD COLUMN job_id bigint REFERENCES plot.image_job ON DELETE SET NULL;
CREATE INDEX ON plot.element_image (job_id);
COMMENT ON COLUMN plot.element_image.job_id IS 'The job that made it; NULL for an upload.';
-- The worker fills in a cost the answer left out (worker/src/costs.ts).
GRANT UPDATE (cost) ON plot.element_image TO partyplot_worker;
GRANT INSERT (estimate) ON plot.image_job TO partyplot_member;

-- As in 005, with the estimate of each pick: [{"model": ..., "resolution": ..., "estimate": 1.25}, ...].
CREATE OR REPLACE FUNCTION api.create_takes(clip_id bigint, picks jsonb, continue_from_previous boolean DEFAULT false)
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
    INSERT INTO plot.take (clip_id, version, model, resolution, continue_from_previous, estimate)
    VALUES (c.id, next, p ->> 'model', nullif(p ->> 'resolution', ''), create_takes.continue_from_previous,
            CASE WHEN jsonb_typeof(p -> 'estimate') = 'number' THEN (p ->> 'estimate')::numeric END)
    RETURNING id INTO id_;
    ids := ids || id_;
    next := next + 1;
  END LOOP;
  RETURN QUERY SELECT * FROM api.take t WHERE t.id = ANY (ids) ORDER BY t.version;
END $$;

CREATE OR REPLACE FUNCTION api.retry_take(take_id bigint) RETURNS SETOF api.take
LANGUAGE sql
SET search_path = pg_catalog, public
AS $$
  SELECT * FROM api.create_takes(
    (SELECT t.clip_id FROM plot.take t WHERE t.id = take_id),
    (SELECT jsonb_build_array(jsonb_strip_nulls(
              jsonb_build_object('model', t.model, 'resolution', t.resolution, 'estimate', t.estimate)))
       FROM plot.take t WHERE t.id = take_id),
    (SELECT t.continue_from_previous FROM plot.take t WHERE t.id = take_id))
$$;

-- Views: the new columns go at the end -----------------------------------------------------------

CREATE OR REPLACE VIEW api.video_model WITH (security_invoker = true) AS
  SELECT m.id, m.name, m.data, m.updated_at, m.trains FROM plot.video_model m;
CREATE OR REPLACE VIEW api.image_model WITH (security_invoker = true) AS
  SELECT m.id, m.name, m.data, m.updated_at, m.trains FROM plot.image_model m;

CREATE OR REPLACE VIEW api.take WITH (security_invoker = true) AS
  SELECT t.id, t.clip_id, (SELECT c.episode_id FROM plot.clip c WHERE c.id = t.clip_id) AS episode_id,
         t.version, t.model, t.resolution, t.continue_from_previous, t.status, t.job_id, t.prompt, t.params,
         t.inputs, t.cost, t.error, t.kept, t.video_key, t.created_by, t.created_at, t.updated_at, t.finished_at,
         plot.file_url(t.video_key) AS video_url,
         plot.file_url(t.video_key, plot.take_file_name(t)) AS download_url,
         plot.file_url(t.last_frame_key) AS last_frame_url,
         t.estimate
    FROM plot.take t;

CREATE OR REPLACE VIEW api.image_job WITH (security_invoker = true) AS
  SELECT j.id, j.element_id, (SELECT el.series_id FROM plot.element el WHERE el.id = j.element_id) AS series_id,
         j.model, j.prompt, j.aspect_ratio, j.n, j.use_existing, j.status, j.cost, j.error, j.created_by, j.created_at,
         j.updated_at, j.look_id, j.estimate
    FROM plot.image_job j;

CREATE OR REPLACE VIEW api.element_image WITH (security_invoker = true) AS
  SELECT i.id, i.element_id, (SELECT el.series_id FROM plot.element el WHERE el.id = i.element_id) AS series_id,
         i.file_key, i.prompt, i.model, i.cost, i.is_primary, i.created_at, plot.file_url(i.file_key) AS url,
         i.name, plot.file_url(i.file_key, plot.file_name(i.name, i.file_key)) AS download_url, i.look_id,
         (SELECT round(j.estimate / j.n, 6) FROM plot.image_job j WHERE j.id = i.job_id) AS estimate
    FROM plot.element_image i;

-- A series' spending: its takes and its library images (spent was the takes alone). Functions, not a join, so the view
-- stays one people can add and change series through. They run as the caller: row security applies.
CREATE FUNCTION plot.spent_on_takes(series_id bigint) RETURNS numeric
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(sum(t.cost), 0) FROM plot.take t
    JOIN plot.clip c ON c.id = t.clip_id JOIN plot.episode e ON e.id = c.episode_id
   WHERE e.series_id = spent_on_takes.series_id
$$;
CREATE FUNCTION plot.spent_on_library(series_id bigint) RETURNS numeric
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT coalesce(sum(j.cost), 0) FROM plot.image_job j JOIN plot.element el ON el.id = j.element_id
   WHERE el.series_id = spent_on_library.series_id
$$;
GRANT EXECUTE ON FUNCTION plot.spent_on_takes(bigint), plot.spent_on_library(bigint) TO partyplot_member;

CREATE OR REPLACE VIEW api.series WITH (security_invoker = true) AS
  SELECT s.id, s.title, s.aspect_ratio, s.notes, s.created_at, s.updated_at,
         (SELECT count(*) FROM plot.episode e WHERE e.series_id = s.id)::int AS episodes,
         plot.spent_on_takes(s.id) + plot.spent_on_library(s.id) AS spent,
         plot.spent_on_takes(s.id) AS spent_on_takes, plot.spent_on_library(s.id) AS spent_on_library
    FROM plot.series s;

-- What this workspace has really paid ------------------------------------------------------------

CREATE VIEW api.model_cost WITH (security_invoker = true) AS
  SELECT 'video ' || t.model || ' ' || coalesce(t.resolution, '') AS id, 'video' AS kind, t.model, t.resolution,
         count(*)::int AS runs, round(sum(t.cost) / sum((t.params ->> 'duration')::numeric), 6) AS per_unit
    FROM plot.take t
   WHERE t.status = 'completed' AND t.cost IS NOT NULL AND (t.params ->> 'duration')::numeric > 0
   GROUP BY t.model, t.resolution
  UNION ALL
  SELECT 'image ' || j.model, 'image', j.model, NULL, count(*)::int, round(sum(j.cost) / sum(j.n), 6)
    FROM plot.image_job j
   WHERE j.status = 'completed' AND j.cost IS NOT NULL
   GROUP BY j.model;
COMMENT ON VIEW api.model_cost IS
  'What the workspace has really paid, per model: per second of video (by resolution) or per image. Estimates use it '
  'when OpenRouter''s price list can''t say in advance.';

GRANT SELECT ON api.model_cost TO partyplot_member;
GRANT INSERT (estimate) ON plot.take TO partyplot_member;

COMMIT;
