-- How long a render took (issue #5): from asking for it to its end (finished_at, 011), in whole seconds, on each take
-- and on each library image (its job's). NULL while it runs, and for what was made before times were kept.

BEGIN;

SET ROLE partyplot_owner;

CREATE OR REPLACE VIEW api.take WITH (security_invoker = true) AS
  SELECT t.id, t.clip_id, (SELECT c.episode_id FROM plot.clip c WHERE c.id = t.clip_id) AS episode_id,
         t.version, t.model, t.resolution, t.continue_from_previous, t.status, t.job_id, t.prompt, t.params,
         t.inputs, t.cost, t.error, t.kept, t.video_key, t.created_by, t.created_at, t.updated_at, t.finished_at,
         plot.file_url(t.video_key) AS video_url,
         plot.file_url(t.video_key, plot.take_file_name(t)) AS download_url,
         plot.file_url(t.last_frame_key) AS last_frame_url,
         t.estimate,
         round(extract(epoch FROM t.finished_at - t.created_at))::int AS render_seconds
    FROM plot.take t;

CREATE OR REPLACE VIEW api.element_image WITH (security_invoker = true) AS
  SELECT i.id, i.element_id, (SELECT el.series_id FROM plot.element el WHERE el.id = i.element_id) AS series_id,
         i.file_key, i.prompt, i.model, i.cost, i.is_primary, i.created_at, plot.file_url(i.file_key) AS url,
         i.name, plot.file_url(i.file_key, plot.file_name(i.name, i.file_key)) AS download_url, i.look_id,
         (SELECT round(j.estimate / j.n, 6) FROM plot.image_job j WHERE j.id = i.job_id) AS estimate, i.job_id,
         (SELECT round(extract(epoch FROM j.finished_at - j.created_at))::int FROM plot.image_job j WHERE j.id = i.job_id)
           AS render_seconds
    FROM plot.element_image i;

COMMENT ON COLUMN api.take.render_seconds IS 'How long it took, from asking for it to its end; NULL until then.';
COMMENT ON COLUMN api.element_image.render_seconds IS 'How long its job took, from asking for it to its end.';

RESET ROLE;

COMMIT;
