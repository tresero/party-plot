-- "Add another clip" can bring new characters: names the clip has that the library doesn't, which the person chose to
-- add. They join the library (a description written there is never overwritten) before the clip is matched to it.

BEGIN;

SET ROLE partyplot_owner;

-- clip: as for plot.upsert_clip, without a number, plus "cast": [{"name", "description"}] to add to the library.
CREATE OR REPLACE FUNCTION api.add_clip(episode_id bigint, clip jsonb) RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  s     bigint;
  n     int;
  c     jsonb;
  chars jsonb;
BEGIN
  SELECT e.series_id INTO s FROM plot.episode e WHERE e.id = add_clip.episode_id;
  IF s IS NULL THEN
    RAISE EXCEPTION 'There is no such episode' USING ERRCODE = 'no_data_found';
  END IF;
  FOR c IN SELECT * FROM jsonb_array_elements(coalesce(clip -> 'cast', '[]')) LOOP
    PERFORM plot.upsert_element(s, 'character', c ->> 'name', coalesce(c ->> 'description', ''));
  END LOOP;
  SELECT coalesce(max(x.number), 0) + 1 INTO n FROM plot.clip x WHERE x.episode_id = add_clip.episode_id;
  SELECT coalesce(jsonb_object_agg(lower(el.name), el.id), '{}') INTO chars
    FROM plot.element el WHERE el.series_id = s AND el.kind = 'character';
  RETURN plot.upsert_clip(s, add_clip.episode_id, (clip - 'cast') || jsonb_build_object('number', n), chars);
END $$;

RESET ROLE;

COMMIT;
