-- Looks, and how big a part each character plays (GitHub issue #1).
--
-- A look is one way a character or place appears: Brady in his suit, Brady wet from the rain, the office at night.
-- Each library image belongs to one look, or to none (general: a face reference). A clip says which look each of its
-- characters is in, and the video model gets that look's images and the general ones, so the wardrobe holds from
-- clip to clip. Main parts show first and in full in the library; supporting parts and extras fold away.

BEGIN;

SET ROLE partyplot_owner;

ALTER TABLE plot.element ADD COLUMN part text NOT NULL DEFAULT 'supporting'
  CONSTRAINT element_part_known CHECK (part IN ('main', 'supporting', 'extra'));
COMMENT ON COLUMN plot.element.part IS
  'main, supporting or extra: main ones show first and in full in the library, the others fold away.';

CREATE TABLE plot.look (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace ON DELETE CASCADE,
  element_id   bigint NOT NULL,
  name         text NOT NULL CONSTRAINT look_name_trimmed CHECK (name = btrim(name) AND name <> ''),
  description  text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (element_id, id),
  FOREIGN KEY (workspace_id, element_id) REFERENCES plot.element (workspace_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX look_name_unique ON plot.look (element_id, lower(name));
COMMENT ON TABLE plot.look IS
  'One way an element appears (Suit, Wet from the rain, Night), with its own images. Deleting it deletes them.';
COMMENT ON COLUMN plot.look.description IS 'What sets it apart, e.g. "navy three-piece suit, tie loosened".';
CREATE TRIGGER touch BEFORE UPDATE ON plot.look FOR EACH ROW EXECUTE FUNCTION plot.touch();

-- Pointing at (element_id, look_id) holds a look to its own element.
ALTER TABLE plot.element_image ADD COLUMN look_id bigint,
  ADD FOREIGN KEY (element_id, look_id) REFERENCES plot.look (element_id, id) ON DELETE CASCADE;
COMMENT ON COLUMN plot.element_image.look_id IS 'The look it shows; none for a general image (a face reference).';
ALTER TABLE plot.image_job ADD COLUMN look_id bigint,
  ADD FOREIGN KEY (element_id, look_id) REFERENCES plot.look (element_id, id) ON DELETE CASCADE;
COMMENT ON COLUMN plot.image_job.look_id IS 'The look the new images go to (and, with use_existing, whose are sent).';
ALTER TABLE plot.clip_element ADD COLUMN look_id bigint,
  ADD FOREIGN KEY (element_id, look_id) REFERENCES plot.look (element_id, id) ON DELETE SET NULL (look_id);
COMMENT ON COLUMN plot.clip_element.look_id IS
  'The look the element is in for this clip: its images go to the model, with the general ones. None: all images.';

DO $$ BEGIN PERFORM plot.keep_workspace_apart('plot.look'); END $$;

-- The reference images an element brings, in order: with a look, that look's then the general ones; without, all of
-- them, general first. The primary image leads its group. For the worker (takes and image jobs).
CREATE FUNCTION plot.reference_images(element_id bigint, look_id bigint) RETURNS text[]
LANGUAGE sql STABLE
SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(array_agg(i.file_key ORDER BY coalesce(i.look_id = $2, false) DESC, i.look_id IS NULL DESC,
                                                i.is_primary DESC, i.id), '{}')
    FROM plot.element_image i
   WHERE i.element_id = $1 AND ($2 IS NULL OR i.look_id IS NULL OR i.look_id = $2)
$$;

-- A new image is named after its element and look: "Brady Suit 2".
CREATE OR REPLACE FUNCTION plot.name_image() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.name := btrim(NEW.name);
  IF NEW.name = '' THEN
    NEW.name := concat_ws(' ', (SELECT el.name FROM plot.element el WHERE el.id = NEW.element_id),
                          (SELECT lk.name FROM plot.look lk WHERE lk.id = NEW.look_id),
                          (SELECT count(*) + 1 FROM plot.element_image i
                            WHERE i.element_id = NEW.element_id AND i.look_id IS NOT DISTINCT FROM NEW.look_id
                              AND i.id <> NEW.id));
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION api.set_clip_look(clip_id bigint, element_id bigint, look_id bigint) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE plot.clip_element ce SET look_id = $3 WHERE ce.clip_id = $1 AND ce.element_id = $2;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That isn''t in the clip' USING ERRCODE = 'no_data_found';
  END IF;
END $$;
COMMENT ON FUNCTION api.set_clip_look(bigint, bigint, bigint) IS
  'Which look an element in a clip is in (edit permission); none means all its images.';

-- An uploaded image, into a look or none. Replaces the two-argument one, so PostgREST has one to call.
DROP FUNCTION api.add_element_image(bigint, text);

-- Views ------------------------------------------------------------------------------------------

CREATE VIEW api.look WITH (security_invoker = true) AS
  SELECT lk.id, lk.element_id, (SELECT el.series_id FROM plot.element el WHERE el.id = lk.element_id) AS series_id,
         lk.name, lk.description, lk.created_at, lk.updated_at
    FROM plot.look lk;

CREATE OR REPLACE VIEW api.element WITH (security_invoker = true) AS
  SELECT el.id, el.series_id, el.kind, el.name, el.description, el.voice_key, el.created_at, el.updated_at,
         plot.file_url(el.voice_key) AS voice_url,
         (SELECT plot.file_url(i.file_key) FROM plot.element_image i WHERE i.element_id = el.id AND i.is_primary)
           AS image_url,
         (SELECT count(*) FROM plot.element_image i WHERE i.element_id = el.id)::int AS images,
         el.part
    FROM plot.element el;

CREATE OR REPLACE VIEW api.element_image WITH (security_invoker = true) AS
  SELECT i.id, i.element_id, (SELECT el.series_id FROM plot.element el WHERE el.id = i.element_id) AS series_id,
         i.file_key, i.prompt, i.model, i.cost, i.is_primary, i.created_at, plot.file_url(i.file_key) AS url,
         i.name, plot.file_url(i.file_key, plot.file_name(i.name, i.file_key)) AS download_url, i.look_id
    FROM plot.element_image i;

CREATE FUNCTION api.add_element_image(element_id bigint, file_key text, look_id bigint DEFAULT NULL)
RETURNS SETOF api.element_image
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  id_ bigint;
BEGIN
  IF file_key !~ '^([A-Za-z0-9._-]+/)*images/[0-9a-f]{64}\.(png|jpg|webp)$' THEN
    RAISE EXCEPTION 'Upload the image first (api.upload_url)' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO plot.element_image (element_id, file_key, look_id)
  VALUES (add_element_image.element_id, add_element_image.file_key, add_element_image.look_id)
  RETURNING id INTO id_;
  RETURN QUERY SELECT * FROM api.element_image i WHERE i.id = id_;
END $$;
COMMENT ON FUNCTION api.add_element_image(bigint, text, bigint) IS
  'Adds an image the browser has put in the bucket (api.upload_url) to an element, in a look or none (edit permission).';

CREATE OR REPLACE VIEW api.image_job WITH (security_invoker = true) AS
  SELECT j.id, j.element_id, (SELECT el.series_id FROM plot.element el WHERE el.id = j.element_id) AS series_id,
         j.model, j.prompt, j.aspect_ratio, j.n, j.use_existing, j.status, j.cost, j.error, j.created_by, j.created_at,
         j.updated_at, j.look_id
    FROM plot.image_job j;

CREATE OR REPLACE VIEW api.clip WITH (security_invoker = true) AS
  SELECT c.id, c.episode_id, c.number, c.title, c.duration, c.prompt, c.created_at, c.updated_at,
         ARRAY(SELECT ce.element_id FROM plot.clip_element ce WHERE ce.clip_id = c.id ORDER BY ce.element_id)
           AS element_ids,
         (SELECT count(*) FROM plot.take t WHERE t.clip_id = c.id)::int AS takes,
         (SELECT t.id FROM plot.take t WHERE t.clip_id = c.id AND t.kept ORDER BY t.version DESC LIMIT 1)
           AS kept_take_id,
         (SELECT coalesce(jsonb_object_agg(ce.element_id, ce.look_id), '{}') FROM plot.clip_element ce
           WHERE ce.clip_id = c.id AND ce.look_id IS NOT NULL) AS looks
    FROM plot.clip c;

RESET ROLE;

GRANT INSERT (look_id) ON plot.image_job TO partyplot_member;
GRANT UPDATE (look_id) ON plot.element_image TO partyplot_member;
GRANT SELECT, INSERT, UPDATE, DELETE ON api.look TO partyplot_member;
GRANT EXECUTE ON FUNCTION api.set_clip_look(bigint, bigint, bigint), api.add_element_image(bigint, text, bigint)
  TO partyplot_member;
GRANT EXECUTE ON FUNCTION plot.reference_images(bigint, bigint) TO partyplot_worker;

COMMIT;
