-- How long renders usually take here, per model (beside what they cost, api.model_cost), so a render that is running
-- can show about how long is left: the median, per second of video (by resolution) or per image job.

BEGIN;

SET ROLE partyplot_owner;

CREATE OR REPLACE VIEW api.model_cost WITH (security_invoker = true) AS
  SELECT 'video ' || t.model || ' ' || coalesce(t.resolution, '') AS id, 'video' AS kind, t.model, t.resolution,
         count(*)::int AS runs, round(sum(t.cost) / sum((t.params ->> 'duration')::numeric), 6) AS per_unit,
         round((percentile_cont(0.5) WITHIN GROUP (
           ORDER BY extract(epoch FROM t.finished_at - t.created_at) / (t.params ->> 'duration')::numeric))::numeric, 1)
           AS typical_seconds
    FROM plot.take t
   WHERE t.status = 'completed' AND t.cost IS NOT NULL AND (t.params ->> 'duration')::numeric > 0
   GROUP BY t.model, t.resolution
  UNION ALL
  SELECT 'image ' || j.model, 'image', j.model, NULL, count(*)::int, round(sum(j.cost) / sum(j.n), 6),
         round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM j.finished_at - j.created_at)))::numeric, 1)
    FROM plot.image_job j
   WHERE j.status = 'completed' AND j.cost IS NOT NULL
   GROUP BY j.model;

COMMENT ON VIEW api.model_cost IS
  'What the workspace has really paid, per model: per second of video (by resolution) or per image. Estimates use it '
  'when OpenRouter''s price list can''t say in advance. typical_seconds: how long a render usually takes, from asking '
  'for it to its end (median), per second of video or per image job; NULL until one has been timed.';

RESET ROLE;

COMMIT;
