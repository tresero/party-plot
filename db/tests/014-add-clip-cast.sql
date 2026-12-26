-- New characters with another clip (014-add-clip-cast.sql): the ones chosen join the library and the clip.
BEGIN;
\ir setup.psql
SELECT plan(4);

SELECT tests.sign_in('ed');
INSERT INTO api.series (title) VALUES ('Harbor Lights');
SELECT api.import_script((SELECT id FROM api.series), jsonb_build_object('number', 1, 'title', 'Low Tide',
  'cast', '[{"name": "Oskar", "description": "17"}]'::jsonb,
  'clips', '[{"number": 1, "title": "One", "prompt": "Oskar waits.", "characters": ["Oskar"]}]'::jsonb));
UPDATE api.element SET description = 'Written in the library' WHERE name = 'Oskar';

SELECT lives_ok(format($$SELECT api.add_clip(%s, '{"title": "Two", "prompt": "Oskar and Lena.",
  "characters": ["Oskar", "Lena", "Pim"], "cast": [{"name": "Lena", "description": "12, freckled"},
  {"name": "Oskar", "description": "ignored"}]}')$$, (SELECT id FROM api.episode)), 'a clip comes with a new character');
SELECT results_eq('SELECT name, description FROM api.element WHERE kind = ''character'' ORDER BY name',
                  $$VALUES ('Lena', '12, freckled'), ('Oskar', 'Written in the library')$$,
                  'who was chosen joins the library, and a description written there stays');
SELECT results_eq($$SELECT el.name FROM api.clip c, unnest(c.element_ids) e(id) JOIN api.element el ON el.id = e.id
                     WHERE c.number = 2 ORDER BY el.name$$, $$VALUES ('Lena'), ('Oskar')$$,
                  'the clip has them; a name nobody added (Pim) is left out');
SELECT tests.sign_in('vi');
SELECT throws_ok(format($$SELECT api.add_clip(%s, '{"prompt": "x", "cast": [{"name": "Zed"}]}')$$,
                 (SELECT id FROM api.episode)), '42501', NULL, 'a viewer adds no one');

SELECT * FROM finish();
ROLLBACK;
