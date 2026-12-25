-- Files leave the bucket when nothing refers to them (007-files.sql): what is let go is queued at once, new files a
-- day ahead, a file still used here or by a workspace sharing the bucket stays, and nobody signed in sees the queue.
-- Library images have names, and their downloads are named after them.
BEGIN;
\ir setup.psql
SELECT plan(22);

CREATE FUNCTION tests.due(p_key text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN due_at <= now() THEN 'now' WHEN due_at > now() + interval '23 hours' THEN 'tomorrow' END
    FROM plot.file_check WHERE key = p_key
$$;

SELECT is(plot.file_name('Jon 3/4 body', 'p/images/abc.png'), 'Jon-3-4-body.png', 'a name makes a tidy file name');
SELECT is(plot.file_name(' -- ', 'x.mp4'), 'file.mp4', 'and an unusable one still makes a file name');

SELECT tests.sign_in('ann');
SELECT api.set_storage('https://s3.us-east-1.amazonaws.com', 'party-a', 'AKIDA', 'secret-a', prefix => 'a/');
INSERT INTO api.series (title) VALUES ('Files');
INSERT INTO tests.fx SELECT 'series', id::text FROM api.series;
INSERT INTO api.element (series_id, kind, name) VALUES (tests.id('series')::bigint, 'character', 'Jon');
INSERT INTO tests.fx SELECT 'jon', id::text FROM api.element;

-- Uploads and names -------------------------------------------------------------------------------
SELECT tests.sign_in('ed');
INSERT INTO tests.fx VALUES ('k1', api.upload_url(repeat('1', 64), 'image/png') ->> 'key'),
                            ('k2', api.upload_url(repeat('2', 64), 'image/png') ->> 'key'),
                            ('voice', api.upload_url(repeat('3', 64), 'audio/mpeg') ->> 'key');
SELECT throws_ok('SELECT * FROM plot.file_check', '42501', NULL, 'nobody signed in sees the queue');
SELECT api.add_element_image(tests.id('jon')::bigint, tests.id('k1'));
SELECT api.add_element_image(tests.id('jon')::bigint, tests.id('k2'));
SELECT api.set_voice(tests.id('jon')::bigint, tests.id('voice'));
SELECT results_eq('SELECT name FROM api.element_image ORDER BY id', $$VALUES ('Jon 1'), ('Jon 2')$$,
                  'new images are named after their character');
UPDATE api.element_image SET name = ' Jon 3/4 body ' WHERE file_key = tests.id('k1');
SELECT is((SELECT name FROM api.element_image WHERE file_key = tests.id('k1')), 'Jon 3/4 body', 'an editor renames one');
SELECT matches((SELECT download_url FROM api.element_image WHERE file_key = tests.id('k1')),
               'response-content-disposition=attachment%3B%20filename%3D%22Jon-3-4-body\.png%22',
               'and its download takes the name');
UPDATE api.element_image SET name = '' WHERE file_key = tests.id('k2');
SELECT is((SELECT name FROM api.element_image WHERE file_key = tests.id('k2')), 'Jon 2', 'an empty name goes back to the default');
SELECT tests.sign_in('vi');
SELECT is_empty($$UPDATE api.element_image SET name = 'mine' RETURNING id$$, 'a viewer renames nothing');

SELECT tests.sign_out();
SELECT is(tests.due(tests.id('k1')), 'tomorrow', 'an upload is queued a day ahead, in case nothing ever uses it');

-- The worker's view ------------------------------------------------------------------------------
SELECT tests.act_as('partyplot_worker');
SELECT ok(plot.file_in_use(tests.id('ws_a')::bigint, tests.id('k1')), 'a file an image uses is in use');
SELECT ok(plot.file_in_use(tests.id('ws_a')::bigint, tests.id('voice')), 'so is a voice sample');
SELECT ok(NOT plot.file_in_use(tests.id('ws_a')::bigint, 'a/images/' || repeat('9', 64) || '.png'), 'a stray one is not');
SELECT matches(plot.sign_url(tests.id('ws_a')::bigint, 'DELETE', tests.id('k1')),
               '^https://party-a\.s3\.us-east-1\.amazonaws\.com/a/images/1{64}\.png\?.*X-Amz-Signature=',
               'the worker can sign a deletion');

-- Letting go -------------------------------------------------------------------------------------
SELECT tests.sign_in('ed');
SELECT is_empty(format('DELETE FROM api.element_image WHERE file_key = %L RETURNING id', tests.id('k2')),
                'an editor may not delete images');
SELECT api.set_voice(tests.id('jon')::bigint, NULL);
SELECT tests.sign_out();
SELECT is(tests.due(tests.id('voice')), 'now', 'a replaced voice sample is let go at once');

-- B shares A's bucket and folder and uses k1 too.
SELECT tests.sign_in('bea');
SELECT api.set_storage('https://s3.us-east-1.amazonaws.com', 'party-a', 'AKIDB', 'secret-b', prefix => 'a/');
INSERT INTO api.series (title) VALUES ('B''s');
INSERT INTO api.element (series_id, kind, name) SELECT id, 'prop', 'Ring' FROM api.series;
SELECT api.add_element_image((SELECT id FROM api.element), tests.id('k1'));

SELECT tests.sign_in('ann');
SELECT isnt_empty(format('DELETE FROM api.element_image WHERE file_key = %L RETURNING id', tests.id('k1')),
                  'the owner deletes an image');
SELECT tests.act_as('partyplot_worker');
SELECT ok(plot.file_in_use(tests.id('ws_a')::bigint, tests.id('k1')),
          'its file stays: another workspace with the same bucket uses it');
SELECT tests.sign_out();
SELECT is(tests.due(tests.id('k1')), 'now', 'but it is checked at once');

-- A finished take, then the whole series goes.
SELECT tests.sign_in('ann');
INSERT INTO api.episode (series_id, number, title) VALUES (tests.id('series')::bigint, 1, 'One');
INSERT INTO api.clip (episode_id, number, prompt) SELECT id, 1, 'x' FROM api.episode;
SELECT tests.sign_out();
INSERT INTO plot.video_model (id, name, data) VALUES ('alibaba/happywan', 'HappyWan', '{}');
INSERT INTO tests.fx VALUES ('video', 'a/videos/' || repeat('4', 64) || '.mp4'), ('frame', 'a/images/' || repeat('5', 64) || '.png');
SELECT tests.sign_in('ann');
SELECT api.set_openrouter_key('sk-or-v1-0123456789abcdef0123');
SELECT api.create_takes((SELECT id FROM api.clip), '[{"model": "alibaba/happywan"}]');
SELECT tests.act_as('partyplot_worker');
UPDATE plot.take SET status = 'completed', video_key = tests.id('video'), last_frame_key = tests.id('frame');
SELECT tests.sign_in('ann');
SELECT matches((SELECT download_url FROM api.take), 'filename%3D%22E01-C01-v1-alibaba-happywan\.mp4%22',
               'a take''s download is still named for its episode, clip, version and model');
SELECT isnt_empty(format('DELETE FROM api.series WHERE id = %s RETURNING id', tests.id('series')), 'the owner deletes the series');
SELECT tests.sign_out();
SELECT results_eq(format('SELECT tests.due(k) FROM unnest(ARRAY[%L, %L, %L]) k', tests.id('video'), tests.id('frame'), tests.id('k2')),
                  $$VALUES ('now'), ('now'), ('now')$$, 'and every file it used is let go: the take, its last frame, images');

SELECT tests.sign_in('ann');
SELECT is((SELECT files_not_removed FROM api.storage), 0, 'Settings shows no files the bucket refused');

SELECT * FROM finish();
ROLLBACK;
