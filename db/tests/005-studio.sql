-- The studio (005-studio.sql): importing a script, the library, queuing takes (only by someone allowed to, within
-- their limit, with a bucket and a key), judging and deleting them, and the worker's view across workspaces.
BEGIN;
\ir setup.psql
SELECT plan(50);

INSERT INTO plot.video_model (id, name, data) VALUES
  ('alibaba/happywan', 'HappyWan', '{}'), ('meta/muse-video-2', 'Muse Video 2', '{}');

CREATE FUNCTION tests.script(p_clips jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('number', 3, 'title', 'The Debt', 'script', 'EPISODE 3 ...',
    'cast', '[{"name": "Marta", "description": "40s, sharp"}, {"name": "Brady Cole", "description": "34"}]'::jsonb,
    'clips', p_clips)
$$;

-- An editor in A imports a script --------------------------------------------------------------
SELECT tests.sign_in('ed');
INSERT INTO api.series (title) VALUES ('The Velvet Debt');
INSERT INTO tests.fx SELECT 'series', id::text FROM api.series WHERE title = 'The Velvet Debt';

SELECT lives_ok(format($$SELECT api.import_script(%s, tests.script('[
  {"number": 1, "title": "The Ask", "duration": 25, "prompt": "Marta slides the envelope.",
   "characters": ["MARTA", "Brady Cole"], "location": {"name": "Velvet Lounge", "description": "Dim bar"}},
  {"number": 2, "title": "The No", "duration": 20, "prompt": "Brady refuses.", "characters": ["Brady Cole"],
   "location": {"name": "velvet lounge", "description": "ignored"}},
  {"number": 3, "title": "Cut later", "duration": 10, "prompt": "Gone.", "characters": [], "location": null}]'))$$,
  tests.id('series')), 'an editor imports a script');
INSERT INTO tests.fx SELECT 'ep', id::text FROM api.episode WHERE series_id = tests.id('series')::bigint;
INSERT INTO tests.fx SELECT 'c' || number, id::text FROM api.clip WHERE episode_id = tests.id('ep')::bigint;
INSERT INTO tests.fx SELECT lower(split_part(name, ' ', 1)), id::text FROM api.element;

SELECT results_eq('SELECT number, title, duration FROM api.clip ORDER BY number',
                  $$VALUES (1, 'The Ask', 25), (2, 'The No', 20), (3, 'Cut later', 10)$$, 'its clips are there');
SELECT results_eq('SELECT kind, name FROM api.element ORDER BY kind, name',
                  $$VALUES ('character', 'Brady Cole'), ('character', 'Marta'), ('location', 'Velvet Lounge')$$,
                  'and its cast and locations, once each whatever the case');
SELECT is((SELECT array_length(element_ids, 1) FROM api.clip WHERE id = tests.id('c1')::bigint), 3,
          'clip 1 has Marta, Brady and the lounge');

UPDATE api.element SET description = 'Written in the library' WHERE id = tests.id('marta')::bigint;
SELECT lives_ok(format($$SELECT api.import_script(%s, tests.script('[
  {"number": 1, "title": "The Ask (rev)", "duration": 25, "prompt": "Marta slides it over.", "characters": ["Marta"]},
  {"number": 2, "title": "The No", "duration": 20, "prompt": "Brady refuses.", "characters": ["Brady Cole"]}]'))$$,
  tests.id('series')), 'a revised draft imports again');
SELECT results_eq('SELECT number, title FROM api.clip ORDER BY number', $$VALUES (1, 'The Ask (rev)'), (2, 'The No')$$,
                  'clips are updated in place and the cut clip is gone');
SELECT is((SELECT id::text FROM api.clip WHERE number = 1), tests.id('c1'), 'clip 1 is the same clip');
SELECT is((SELECT description FROM api.element WHERE id = tests.id('marta')::bigint), 'Written in the library',
          'an import never overwrites a description written in the library');

-- Library images ------------------------------------------------------------------------------
SELECT throws_ok(format($$SELECT api.add_element_image(%s, 'images/../x.png')$$, tests.id('marta')), '22023', NULL,
                 'only uploaded images are added');
SELECT lives_ok(format($$SELECT api.add_element_image(%s, 'images/%s.png')$$, tests.id('marta'), repeat('a', 64)),
                'an uploaded image is added');
SELECT lives_ok(format($$SELECT api.add_element_image(%s, 'images/%s.jpg')$$, tests.id('marta'), repeat('b', 64)),
                'and another');
SELECT results_eq('SELECT file_key LIKE ''%aaaa%'', is_primary FROM api.element_image ORDER BY id',
                  $$VALUES (true, true), (false, false)$$, 'the first image is the primary one');
SELECT lives_ok(format('SELECT api.set_primary_image(%s)', (SELECT max(id) FROM api.element_image)),
                'the editor picks another');
SELECT results_eq('SELECT is_primary FROM api.element_image ORDER BY id', $$VALUES (false), (true)$$,
                  'and only that one is primary');
SELECT throws_ok($$UPDATE api.element_image SET file_key = 'x'$$, '42501', NULL, 'an image''s file never changes');

-- Takes ----------------------------------------------------------------------------------------
SELECT throws_ok(format($$SELECT api.create_takes(%s, '[{"model": "alibaba/happywan"}]')$$, tests.id('c1')),
                 'P0002', 'This workspace has no storage yet: someone with the settings permission sets it up under Settings',
                 'nothing is generated without a bucket to keep it in');
SELECT tests.sign_in('ann');
SELECT api.set_storage('http://localhost:9010', 'dev', 'k', 's', path_style => true);
SELECT tests.sign_in('ed');
SELECT throws_ok(format($$SELECT api.create_takes(%s, '[{"model": "alibaba/happywan"}]')$$, tests.id('c1')),
                 'P0002', 'This workspace has no OpenRouter key yet: someone with the settings permission adds it under Settings',
                 'nor without the workspace''s own OpenRouter key to pay with');
SELECT tests.sign_in('ann');
SELECT api.set_openrouter_key('sk-or-v1-0123456789abcdef0123');
SELECT tests.sign_in('vi');
SELECT throws_ok(format($$SELECT api.create_takes(%s, '[{"model": "alibaba/happywan"}]')$$, tests.id('c1')),
                 '42501', 'Your role in this workspace doesn''t allow this', 'a viewer generates nothing');
SELECT throws_ok(format($$INSERT INTO api.image_job (element_id, model, prompt) VALUES (%s, 'google/x', 'portrait')$$,
                        tests.id('marta')), '42501', NULL, 'not even library images');
SELECT tests.sign_in('ed');
SELECT lives_ok(format($$INSERT INTO api.image_job (element_id, model, prompt) VALUES (%s, 'google/x', 'portrait')$$,
                       tests.id('marta')), 'an editor asks for generated images');
SELECT throws_ok($$UPDATE plot.image_job SET status = 'completed'$$, '42501', NULL, 'but can''t mark them done');
SELECT throws_ok(format($$SELECT api.create_takes(%s, '[{"model": "x/nope"}]')$$, tests.id('c1')),
                 '22023', 'OpenRouter has no video model x/nope', 'only real models');
SELECT throws_ok(format($$SELECT api.create_takes(%s, '[{"model": "a"}, {"model": "b"}, {"model": "c"}, {"model": "d"}]')$$,
                        tests.id('c1')), '22023', 'Pick one to three models', 'at most three at once');
SELECT throws_ok(format($$SELECT api.create_takes(%s, '[{"model": "alibaba/happywan"}]', true)$$, tests.id('c2')),
                 '22023', 'Clip 1 has no finished take to continue from', 'no continuing from a clip with no take');
SELECT results_eq(format($$SELECT version, model, status FROM api.create_takes(%s,
                    '[{"model": "alibaba/happywan", "resolution": "720p"}, {"model": "meta/muse-video-2"}]')$$,
                    tests.id('c1')),
                  $$VALUES (1, 'alibaba/happywan', 'pending'), (2, 'meta/muse-video-2', 'pending')$$,
                  'two models make v1 and v2');
INSERT INTO tests.fx SELECT 'v' || version, id::text FROM api.take;
SELECT results_eq(format('SELECT version, model, resolution FROM api.retry_take(%s)', tests.id('v1')),
                  $$VALUES (3, 'alibaba/happywan', '720p')$$, 'again makes v3 with the same settings');
SELECT is((SELECT created_by::text FROM api.take WHERE version = 1), tests.id('ed'), 'a take records who asked for it');
SELECT throws_ok(format($$UPDATE api.take SET status = 'completed', cost = 0 WHERE id = %s$$, tests.id('v1')),
                 '42501', NULL, 'an editor can''t mark a take done or set its cost');
SELECT throws_ok($$INSERT INTO plot.take (clip_id, version, model, status) VALUES (1, 9, 'x', 'completed')$$,
                 '42501', NULL, 'nor add a finished one');
SELECT is_empty(format('DELETE FROM api.take WHERE id = %s RETURNING id', tests.id('v2')), 'nor delete a take');
SELECT is_empty(format('DELETE FROM api.clip WHERE id = %s RETURNING id', tests.id('c1')),
                'nor a clip that has takes');

-- The worker -----------------------------------------------------------------------------------
SELECT tests.sign_in('bea');
INSERT INTO api.series (title) VALUES ('B Show');
SELECT is_empty('SELECT 1 FROM api.take', 'B sees none of A''s takes');
SELECT throws_ok(format($$SELECT api.create_takes(%s, '[{"model": "alibaba/happywan"}]')$$, tests.id('c1')),
                 'P0002', 'There is no such clip', 'and can''t queue takes of A''s clips');
SELECT throws_ok(format($$SELECT api.import_script(%s, tests.script('[{"number": 1}]'))$$, tests.id('series')),
                 'P0002', 'There is no such series', 'or import into A''s series');

SELECT tests.act_as('partyplot_worker');
SELECT is((SELECT count(*)::int FROM plot.take WHERE status = 'pending'), 3, 'the worker sees every pending take');
SELECT is((SELECT count(*)::int FROM plot.series), 2, 'in every workspace');
SELECT lives_ok(format($$UPDATE plot.take SET status = 'completed', cost = 2.475, video_key = 'videos/%s.mp4',
                                  last_frame_key = 'images/%s.png' WHERE id = %s$$,
                       repeat('c', 64), repeat('d', 64), tests.id('v1')), 'and finishes them');
SELECT matches(plot.sign_url(tests.id('ws_a')::bigint, 'PUT', 'videos/x.mp4'), '^http://localhost:9010/dev/videos/x\.mp4\?',
               'it signs uploads to the take''s workspace bucket');
SELECT is(plot.sign_url(tests.id('ws_b')::bigint, 'GET', 'x'), NULL, 'and nothing for a workspace without one');

-- Judging and stats ----------------------------------------------------------------------------
SELECT tests.sign_in('ed');
SELECT lives_ok(format('UPDATE api.take SET kept = true WHERE id = %s', tests.id('v1')), 'the editor keeps v1');
SELECT matches((SELECT download_url FROM api.take WHERE id = tests.id('v1')::bigint),
               'response-content-disposition=attachment%3B%20filename%3D%22E03-C01-v1-alibaba-happywan\.mp4%22',
               'a take downloads as E03-C01-v1-alibaba-happywan.mp4');
SELECT results_eq('SELECT clips_kept, spent FROM api.episode', $$VALUES (1, 2.475::numeric)$$,
                  'the episode counts kept clips and money spent');
SELECT results_eq('SELECT model, takes, kept, cost_per_kept FROM api.model_stats',
                  $$VALUES ('alibaba/happywan', 1, 1, 2.4750::numeric)$$, 'and cost per kept take by model');
SELECT lives_ok(format($$SELECT api.create_takes(%s, '[{"model": "meta/muse-video-2"}]', true)$$, tests.id('c2')),
                'clip 2 can now continue from clip 1''s ending');

-- A monthly limit --------------------------------------------------------------------------------
SELECT tests.sign_out();
UPDATE plot.member SET monthly_limit = 2 WHERE user_id = tests.id('ed')::uuid;
SELECT tests.sign_in('ed');
SELECT throws_ok(format($$SELECT api.create_takes(%s, '[{"model": "alibaba/happywan"}]')$$, tests.id('c2')),
                 '42501', 'You have reached your monthly limit: $2.48 of $2.00 spent',
                 'with $2.475 spent of a $2 limit, the editor can''t start another take');
SELECT tests.sign_in('ann');
SELECT lives_ok(format($$SELECT api.create_takes(%s, '[{"model": "alibaba/happywan"}]')$$, tests.id('c2')),
                'the owner, with no limit, still can: limits are per person');

-- Deleting ---------------------------------------------------------------------------------------
SELECT tests.sign_in('ed');
INSERT INTO api.clip (episode_id, number, title) VALUES (tests.id('ep')::bigint, 9, 'Spare');
SELECT isnt_empty('DELETE FROM api.clip WHERE number = 9 RETURNING id', 'an editor removes a clip with no takes yet');
SELECT tests.sign_in('ann');
SELECT isnt_empty(format('DELETE FROM api.take WHERE id = %s RETURNING id', tests.id('v2')), 'the owner deletes a take');
SELECT isnt_empty(format('DELETE FROM api.series WHERE id = %s RETURNING id', tests.id('series')),
                  'and a whole series');
SELECT is_empty('SELECT 1 FROM api.take UNION ALL SELECT 1 FROM api.element', 'with everything in it');

SELECT * FROM finish();
ROLLBACK;
