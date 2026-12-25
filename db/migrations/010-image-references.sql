-- Library images made from images someone picked: an image job names its references (reference_ids, in order),
-- any images in the workspace's library, this series' or another's (a spinoff's cast). They replace use_existing,
-- which sent whichever of the element's images came first. The worker records exactly what it sent (inputs) and
-- names each reference in the prompt ("References — image 1: Jo front").

BEGIN;

SET ROLE partyplot_owner;

DROP VIEW api.image_job;

ALTER TABLE plot.image_job
  DROP COLUMN use_existing,
  ADD COLUMN reference_ids bigint[] NOT NULL DEFAULT '{}'
    CONSTRAINT image_job_references_few CHECK (cardinality(reference_ids) <= 16),
  ADD COLUMN inputs jsonb;
COMMENT ON COLUMN plot.image_job.reference_ids IS
  'The library images to send with the prompt, in order (plot.element_image ids in the same workspace).';
COMMENT ON COLUMN plot.image_job.inputs IS
  'What was sent, as for a take: {"images": [{"key": ..., "label": ...}]}, the label being the image''s name.';
GRANT INSERT (reference_ids) ON plot.image_job TO partyplot_member;

CREATE FUNCTION plot.check_references() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF (SELECT count(*) FROM plot.element_image i
       WHERE i.id = ANY (NEW.reference_ids) AND i.workspace_id = NEW.workspace_id)
     <> cardinality(NEW.reference_ids)
     OR cardinality(NEW.reference_ids) <> (SELECT count(DISTINCT r) FROM unnest(NEW.reference_ids) r) THEN
    RAISE EXCEPTION 'Every reference must be an image in this workspace''s library, each once'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_references BEFORE INSERT OR UPDATE OF reference_ids ON plot.image_job
  FOR EACH ROW EXECUTE FUNCTION plot.check_references();

CREATE VIEW api.image_job WITH (security_invoker = true) AS
  SELECT j.id, j.element_id, (SELECT el.series_id FROM plot.element el WHERE el.id = j.element_id) AS series_id,
         j.model, j.prompt, j.aspect_ratio, j.n, j.status, j.cost, j.error, j.created_by, j.created_at, j.updated_at,
         j.look_id, j.estimate, j.reference_ids, j.inputs
    FROM plot.image_job j;
COMMENT ON VIEW api.image_job IS
  'Library images to generate: from the prompt and the picked references, saved to the element (and look).';
GRANT SELECT, INSERT, DELETE ON api.image_job TO partyplot_member;

-- An image shows the job that made it, so "Reuse" can load what it was made from.
CREATE OR REPLACE VIEW api.element_image WITH (security_invoker = true) AS
  SELECT i.id, i.element_id, (SELECT el.series_id FROM plot.element el WHERE el.id = i.element_id) AS series_id,
         i.file_key, i.prompt, i.model, i.cost, i.is_primary, i.created_at, plot.file_url(i.file_key) AS url,
         i.name, plot.file_url(i.file_key, plot.file_name(i.name, i.file_key)) AS download_url, i.look_id,
         (SELECT round(j.estimate / j.n, 6) FROM plot.image_job j WHERE j.id = i.job_id) AS estimate, i.job_id
    FROM plot.element_image i;

COMMIT;
