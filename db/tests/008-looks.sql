-- Looks and parts (008-looks.sql): images belong to a look or none, a clip says which look each element is in, the
-- worker sends that look's images and the general ones, and a look is held to its own element and workspace.
BEGIN;
\ir setup.psql
SELECT plan(23);

CREATE FUNCTION tests.img(n int) RETURNS text LANGUAGE sql AS $$ SELECT 'images/' || repeat(n::text, 64) || '.png' $$;

SELECT tests.sign_in('ed');
INSERT INTO api.series (title) VALUES ('Looks');
INSERT INTO api.element (series_id, kind, name) SELECT id, 'character', 'Brady' FROM api.series;
INSERT INTO api.element (series_id, kind, name) SELECT id, 'character', 'Marta' FROM api.series;
INSERT INTO tests.fx SELECT lower(name), id::text FROM api.element;

SELECT is((SELECT part FROM api.element WHERE name = 'Brady'), 'supporting', 'a new character is a supporting part');
SELECT lives_ok($$UPDATE api.element SET part = 'main' WHERE name = 'Brady'$$, 'an editor makes Brady a main part');
SELECT throws_ok($$UPDATE api.element SET part = 'lead' WHERE name = 'Brady'$$, '23514', NULL, 'parts are main, supporting or extra');

-- Looks and their images -------------------------------------------------------------------------
INSERT INTO api.look (element_id, name, description) VALUES (tests.id('brady')::bigint, 'Suit', 'navy three-piece');
INSERT INTO api.look (element_id, name) VALUES (tests.id('brady')::bigint, 'Wet');
INSERT INTO api.look (element_id, name) VALUES (tests.id('marta')::bigint, 'Gala');
INSERT INTO tests.fx SELECT lower(name), id::text FROM api.look;
SELECT throws_ok(format($$INSERT INTO api.look (element_id, name) VALUES (%s, 'suit')$$, tests.id('brady')), '23505', NULL,
                 'a look''s name is Brady''s once, whatever the case');
SELECT results_eq('SELECT name, series_id FROM api.look WHERE element_id = ' || tests.id('brady') || ' ORDER BY name',
                  format('VALUES (%L, %s::bigint), (%L, %s::bigint)', 'Suit', (SELECT id FROM api.series), 'Wet', (SELECT id FROM api.series)),
                  'looks show with their series');

SELECT api.add_element_image(tests.id('brady')::bigint, tests.img(1));
SELECT api.add_element_image(tests.id('brady')::bigint, tests.img(2), tests.id('suit')::bigint);
SELECT api.add_element_image(tests.id('brady')::bigint, tests.img(3), tests.id('suit')::bigint);
SELECT api.add_element_image(tests.id('brady')::bigint, tests.img(4), tests.id('wet')::bigint);
SELECT results_eq('SELECT name FROM api.element_image ORDER BY id',
                  $$VALUES ('Brady 1'), ('Brady Suit 1'), ('Brady Suit 2'), ('Brady Wet 1')$$,
                  'images are named after their character and look');
SELECT throws_ok(format('SELECT api.add_element_image(%s, %L, %s)', tests.id('brady'), tests.img(5), tests.id('gala')),
                 '23503', NULL, 'an image can''t go in another character''s look');
SELECT lives_ok(format('UPDATE api.element_image SET look_id = %s WHERE file_key = %L', tests.id('wet'), tests.img(3)),
                'an editor moves an image to another look');
SELECT lives_ok(format('UPDATE api.element_image SET look_id = %s WHERE file_key = %L', tests.id('suit'), tests.img(3)),
                'and back');

-- Clips ------------------------------------------------------------------------------------------
INSERT INTO api.episode (series_id, number, title) SELECT id, 1, 'One' FROM api.series;
INSERT INTO api.clip (episode_id, number, prompt) SELECT id, 1, 'Brady walks in.' FROM api.episode;
INSERT INTO tests.fx SELECT 'clip', id::text FROM api.clip;
SELECT api.set_clip_elements(tests.id('clip')::bigint, ARRAY[tests.id('brady')::bigint]);
SELECT lives_ok(format('SELECT api.set_clip_look(%s, %s, %s)', tests.id('clip'), tests.id('brady'), tests.id('suit')),
                'an editor puts Brady in his suit for the clip');
SELECT is((SELECT looks FROM api.clip), jsonb_build_object(tests.id('brady'), tests.id('suit')::bigint), 'the clip shows it');
SELECT throws_ok(format('SELECT api.set_clip_look(%s, %s, %s)', tests.id('clip'), tests.id('brady'), tests.id('gala')),
                 '23503', NULL, 'not in Marta''s look');
SELECT throws_ok(format('SELECT api.set_clip_look(%s, %s, %s)', tests.id('clip'), tests.id('marta'), tests.id('gala')),
                 'P0002', NULL, 'nor for someone who isn''t in the clip');
SELECT lives_ok(format('SELECT api.set_clip_elements(%s, ARRAY[%s, %s])', tests.id('clip'), tests.id('brady'), tests.id('marta')),
                'adding Marta to the clip');
SELECT is((SELECT looks FROM api.clip), jsonb_build_object(tests.id('brady'), tests.id('suit')::bigint),
          'keeps Brady in his suit');

SELECT tests.act_as('partyplot_worker');
SELECT is(plot.reference_images(tests.id('brady')::bigint, tests.id('suit')::bigint),
          ARRAY[tests.img(2), tests.img(3), tests.img(1)], 'in a look the model gets its images, then the general ones');
SELECT is(plot.reference_images(tests.id('brady')::bigint, NULL),
          ARRAY[tests.img(1), tests.img(2), tests.img(3), tests.img(4)], 'with none, every image, general first');

-- Who may do what --------------------------------------------------------------------------------
SELECT tests.sign_in('vi');
SELECT throws_ok(format($$INSERT INTO api.look (element_id, name) VALUES (%s, 'Mine')$$, tests.id('brady')), '42501', NULL,
                 'a viewer adds no looks');
SELECT tests.sign_in('ed');
SELECT is_empty(format('DELETE FROM api.look WHERE id = %s RETURNING id', tests.id('suit')),
                'an editor can''t delete a look (it deletes its images)');
SELECT tests.sign_in('bea');
SELECT is_empty('SELECT 1 FROM api.look', 'B sees none of A''s looks');

SELECT tests.sign_in('ann');
SELECT isnt_empty(format('DELETE FROM api.look WHERE id = %s RETURNING id', tests.id('suit')), 'the owner deletes the suit');
SELECT results_eq('SELECT name FROM api.element_image ORDER BY id', $$VALUES ('Brady 1'), ('Brady Wet 1')$$,
                  'its images go with it');
SELECT is((SELECT looks FROM api.clip), '{}'::jsonb, 'and the clip goes back to all of Brady''s images');

SELECT * FROM finish();
ROLLBACK;
