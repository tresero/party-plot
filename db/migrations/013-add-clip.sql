-- Another clip from its script, on an episode's page ("Add another clip"): it goes after the last one, with who is in
-- it from the library and its location (added to the library if new). One clip is saved the same way here and in a
-- script import (plot.upsert_clip), which now uses it.

BEGIN;

SET ROLE partyplot_owner;

-- clip: {"number", "title", "duration", "prompt", "characters": ["Marta"], "location": {"name", "description"} | null}
-- chars: lower-case character name → element id, for the names a clip may mention.
CREATE FUNCTION plot.upsert_clip(series_id bigint, ep bigint, clip jsonb, chars jsonb) RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  cl  bigint;
  ids bigint[];
BEGIN
  INSERT INTO plot.clip (episode_id, number, title, duration, prompt)
  VALUES (ep, (clip ->> 'number')::int, coalesce(clip ->> 'title', ''), (clip ->> 'duration')::int,
          coalesce(clip ->> 'prompt', ''))
  ON CONFLICT (episode_id, number) DO UPDATE
    SET title = excluded.title, duration = excluded.duration, prompt = excluded.prompt
  RETURNING id INTO cl;
  SELECT coalesce(array_agg((chars ->> lower(n))::bigint), '{}') INTO ids
    FROM jsonb_array_elements_text(coalesce(clip -> 'characters', '[]')) n
   WHERE chars ? lower(n);
  IF jsonb_typeof(clip -> 'location') = 'object' THEN
    ids := ids || plot.upsert_element(upsert_clip.series_id, 'location', clip -> 'location' ->> 'name',
                                      coalesce(clip -> 'location' ->> 'description', ''));
  END IF;
  INSERT INTO plot.clip_element (clip_id, element_id) SELECT cl, unnest(ids) ON CONFLICT DO NOTHING;
  RETURN cl;
END $$;
COMMENT ON FUNCTION plot.upsert_clip(bigint, bigint, jsonb, jsonb) IS
  'Saves one clip of an episode by its number, with who is in it and its location. For api.import_script and '
  'api.add_clip.';

CREATE OR REPLACE FUNCTION api.import_script(series_id bigint, episode jsonb) RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  ep     bigint;
  c      jsonb;
  chars  jsonb := '{}';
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
    PERFORM plot.upsert_clip(import_script.series_id, ep, c, chars);
  END LOOP;

  DELETE FROM plot.clip x
   WHERE x.episode_id = ep
     AND x.number <> ALL (SELECT (j ->> 'number')::int FROM jsonb_array_elements(episode -> 'clips') j)
     AND NOT EXISTS (SELECT FROM plot.take t WHERE t.clip_id = x.id);
  RETURN ep;
END $$;

-- clip: as for plot.upsert_clip, without a number (one given is ignored). Characters are matched by name to the
-- series' library.
CREATE FUNCTION api.add_clip(episode_id bigint, clip jsonb) RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
#variable_conflict use_column
DECLARE
  s     bigint;
  n     int;
  chars jsonb;
BEGIN
  SELECT e.series_id INTO s FROM plot.episode e WHERE e.id = add_clip.episode_id;
  IF s IS NULL THEN
    RAISE EXCEPTION 'There is no such episode' USING ERRCODE = 'no_data_found';
  END IF;
  SELECT coalesce(max(c.number), 0) + 1 INTO n FROM plot.clip c WHERE c.episode_id = add_clip.episode_id;
  SELECT coalesce(jsonb_object_agg(lower(el.name), el.id), '{}') INTO chars
    FROM plot.element el WHERE el.series_id = s AND el.kind = 'character';
  RETURN plot.upsert_clip(s, add_clip.episode_id, clip || jsonb_build_object('number', n), chars);
END $$;
COMMENT ON FUNCTION api.add_clip(bigint, jsonb) IS
  'Adds a clip after an episode''s last one and returns its id (edit permission).';

RESET ROLE;

GRANT EXECUTE ON FUNCTION plot.upsert_clip(bigint, bigint, jsonb, jsonb), api.add_clip(bigint, jsonb)
  TO partyplot_member;

COMMIT;
