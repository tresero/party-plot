-- Another clip (013-add-clip.sql): after the last one, with its cast from the library and its location; only by
-- someone who edits, and only in their own workspace.
BEGIN;
\ir setup.psql
SELECT plan(8);

SELECT tests.sign_in('ed');
INSERT INTO api.series (title) VALUES ('The Velvet Debt');
SELECT api.import_script((SELECT id FROM api.series), jsonb_build_object('number', 1, 'title', 'The Debt',
  'cast', '[{"name": "Marta", "description": "40s"}, {"name": "Brady Cole", "description": "34"}]'::jsonb,
  'clips', '[{"number": 1, "title": "The Ask", "duration": 25, "prompt": "Marta asks.", "characters": ["Marta"],
              "location": {"name": "Velvet Lounge", "description": "Dim bar"}},
             {"number": 2, "title": "The No", "duration": 20, "prompt": "Brady refuses.", "characters": ["Brady Cole"]}]'::jsonb));
INSERT INTO tests.fx SELECT 'ep', id::text FROM api.episode;

SELECT lives_ok(format($$SELECT api.add_clip(%s, '{"number": 7, "title": "Brady Calls It", "duration": 30,
  "prompt": "Brady thumbs his phone.", "characters": ["brady cole", "MARTA", "Danny"],
  "location": {"name": "Rooftop", "description": "EXT. ROOFTOP — NIGHT"}}')$$, tests.id('ep')), 'an editor adds a clip');
SELECT results_eq('SELECT number, title, duration, prompt FROM api.clip ORDER BY number',
                  $$VALUES (1, 'The Ask', 25, 'Marta asks.'), (2, 'The No', 20, 'Brady refuses.'),
                           (3, 'Brady Calls It', 30, 'Brady thumbs his phone.')$$,
                  'it goes after the last clip, whatever number it was given');
SELECT results_eq($$SELECT el.name FROM api.clip c, unnest(c.element_ids) e(id) JOIN api.element el ON el.id = e.id
                     WHERE c.number = 3 ORDER BY el.name$$,
                  $$VALUES ('Brady Cole'), ('Marta'), ('Rooftop')$$,
                  'with the library''s characters it names, whatever the case, and its location');
SELECT is((SELECT count(*) FROM api.element WHERE kind = 'location'), 2::bigint, 'a new location joins the library');
SELECT is((SELECT count(*) FROM api.element WHERE name = 'Danny'), 0::bigint, 'a name not in the library adds nobody');

SELECT lives_ok(format($$SELECT api.add_clip(%s, '{"prompt": "INT. VELVET LOUNGE — NIGHT. Marta waits."}')$$, tests.id('ep')),
                'a clip with only a prompt is added too');

SELECT tests.sign_in('vi');
SELECT throws_ok(format($$SELECT api.add_clip(%s, '{"prompt": "x"}')$$, tests.id('ep')), '42501', NULL,
                 'a viewer adds no clip');

SELECT tests.sign_in('bea');
SELECT throws_ok(format($$SELECT api.add_clip(%s, '{"prompt": "x"}')$$, tests.id('ep')), 'P0002', 'There is no such episode',
                 'nor does another workspace');

SELECT * FROM finish();
ROLLBACK;
