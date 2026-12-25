-- When a render finished, for how long it took (issue #5): image jobs gain finished_at like takes, and the database
-- stamps it on both when one becomes completed or failed, so no code path can forget it. Past image jobs get the time
-- their images were saved; failed ones from before stay unknown.

BEGIN;

SET ROLE partyplot_owner;

ALTER TABLE plot.image_job ADD COLUMN finished_at timestamptz;
COMMENT ON COLUMN plot.image_job.finished_at IS 'When it became completed or failed (set by plot.stamp_finished).';

CREATE FUNCTION plot.stamp_finished() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.status IN ('completed', 'failed') AND OLD.status NOT IN ('completed', 'failed') THEN
    NEW.finished_at := now();
  END IF;
  RETURN NEW;
END
$$;
COMMENT ON FUNCTION plot.stamp_finished() IS 'Sets finished_at when a take or image job becomes completed or failed.';

CREATE TRIGGER stamp_finished BEFORE UPDATE OF status ON plot.take
  FOR EACH ROW EXECUTE FUNCTION plot.stamp_finished();
CREATE TRIGGER stamp_finished BEFORE UPDATE OF status ON plot.image_job
  FOR EACH ROW EXECUTE FUNCTION plot.stamp_finished();

CREATE OR REPLACE VIEW api.image_job WITH (security_invoker = true) AS
  SELECT j.id, j.element_id, (SELECT el.series_id FROM plot.element el WHERE el.id = j.element_id) AS series_id,
         j.model, j.prompt, j.aspect_ratio, j.n, j.status, j.cost, j.error, j.created_by, j.created_at, j.updated_at,
         j.look_id, j.estimate, j.reference_ids, j.inputs, j.finished_at
    FROM plot.image_job j;

RESET ROLE;

-- As the one running migrations: every workspace's rows (row security hides them all from partyplot_owner).
UPDATE plot.image_job j SET finished_at = (SELECT min(i.created_at) FROM plot.element_image i WHERE i.job_id = j.id)
 WHERE j.status = 'completed';

COMMIT;
