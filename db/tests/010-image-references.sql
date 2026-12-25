-- Image references (010-image-references.sql): a job sends the images someone picked, in order, from any series of
-- the workspace, never another workspace's, each once.
BEGIN;
\ir setup.psql
SELECT plan(8);

CREATE FUNCTION tests.img(n int) RETURNS text LANGUAGE sql AS $$ SELECT 'images/' || repeat(n::text, 64) || '.png' $$;

SELECT tests.sign_in('ann');
SELECT api.set_storage('http://localhost:9010', 'dev', 'k', 's', path_style => true);
SELECT api.set_openrouter_key('sk-or-v1-0123456789abcdef0123');
INSERT INTO api.series (title) VALUES ('Main show'), ('Spinoff');
INSERT INTO api.element (series_id, kind, name) SELECT id, 'character', 'Jo' FROM api.series WHERE title = 'Main show';
INSERT INTO api.element (series_id, kind, name) SELECT id, 'character', 'Jo' FROM api.series WHERE title = 'Spinoff';
INSERT INTO tests.fx SELECT 'jo_' || lower(split_part(s.title, ' ', 1)), e.id::text
  FROM api.element e JOIN api.series s ON s.id = e.series_id;
SELECT api.add_element_image(tests.id('jo_main')::bigint, tests.img(1));
SELECT api.add_element_image(tests.id('jo_main')::bigint, tests.img(2));
UPDATE api.element_image SET name = 'Jo front' WHERE file_key = tests.img(1);
INSERT INTO tests.fx SELECT 'front', id::text FROM api.element_image WHERE file_key = tests.img(1);
INSERT INTO tests.fx SELECT 'side', id::text FROM api.element_image WHERE file_key = tests.img(2);

SELECT tests.sign_in('bea');
INSERT INTO api.series (title) VALUES ('B show');
INSERT INTO api.element (series_id, kind, name) SELECT id, 'character', 'Bo' FROM api.series;
SELECT api.add_element_image((SELECT id FROM api.element), tests.img(3));
INSERT INTO tests.fx SELECT 'bo_image', id::text FROM api.element_image;
INSERT INTO tests.fx SELECT 'bo', id::text FROM api.element;

SELECT tests.sign_in('ed');
SELECT lives_ok(format($$INSERT INTO api.image_job (element_id, model, prompt, reference_ids)
                         VALUES (%s, 'google/x', 'Headshot', ARRAY[%s, %s]::bigint[])$$,
                       tests.id('jo_main'), tests.id('side'), tests.id('front')), 'an editor picks two references');
SELECT is((SELECT reference_ids FROM api.image_job), ARRAY[tests.id('side')::bigint, tests.id('front')::bigint],
          'in the order picked');
SELECT lives_ok(format($$INSERT INTO api.image_job (element_id, model, prompt, reference_ids)
                         VALUES (%s, 'google/x', 'Older', ARRAY[%s]::bigint[])$$, tests.id('jo_spinoff'), tests.id('front')),
                'the spinoff''s Jo can be made from the main show''s image');
SELECT throws_ok(format($$INSERT INTO api.image_job (element_id, model, prompt, reference_ids)
                          VALUES (%s, 'google/x', 'x', ARRAY[%s]::bigint[])$$, tests.id('jo_main'), tests.id('bo_image')),
                 '22023', 'Every reference must be an image in this workspace''s library, each once',
                 'never another workspace''s image');
SELECT throws_ok(format($$INSERT INTO api.image_job (element_id, model, prompt, reference_ids)
                          VALUES (%s, 'google/x', 'x', ARRAY[%s, %s]::bigint[])$$, tests.id('jo_main'), tests.id('front'), tests.id('front')),
                 '22023', NULL, 'each image once');
SELECT throws_ok(format($$INSERT INTO api.image_job (element_id, model, prompt, reference_ids)
                          VALUES (%s, 'google/x', 'x', ARRAY[%s, 999999]::bigint[])$$, tests.id('jo_main'), tests.id('front')),
                 '22023', NULL, 'and only images that exist');
SELECT throws_ok(format($$INSERT INTO api.image_job (element_id, model, prompt, reference_ids)
                          VALUES (%s, 'google/x', 'x', (SELECT array_agg(g) FROM generate_series(1, 17) g))$$, tests.id('jo_main')),
                 NULL, NULL, 'at most 16');
SELECT lives_ok(format($$INSERT INTO api.image_job (element_id, model, prompt) VALUES (%s, 'google/x', 'From text alone')$$,
                       tests.id('jo_main')), 'or none: from the prompt alone');

SELECT * FROM finish();
ROLLBACK;
