-- A workspace's own bucket and OpenRouter key (004-storage.sql): links are signed correctly, secrets never come back
-- out, only the settings permission changes them, and a workspace only ever uses its own.
BEGIN;
\ir setup.psql
SELECT plan(29);

-- AWS's published example of a presigned GET (Signature V4, "Authenticating Requests: Using Query Parameters").
SELECT is(
  plot.presign('GET', 'https://s3.amazonaws.com', 'us-east-1', 'examplebucket', false,
               'AKIAIOSFODNN7EXAMPLE', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'test.txt',
               86400, '2013-05-24 00:00:00+00'),
  'https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256'
  '&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z'
  '&X-Amz-Expires=86400&X-Amz-SignedHeaders=host'
  '&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
  'a presigned GET matches AWS''s worked example');
SELECT is(plot.uri_encode('a b/ç~.mp4', true), 'a%20b/%C3%A7~.mp4', 'keys are percent-encoded, slashes kept in paths');
SELECT matches(
  plot.presign('PUT', 'http://localhost:9010', 'us-east-1', 'dev', true, 'k', 's', 'x/y.png', 900, now()),
  '^http://localhost:9010/dev/x/y\.png\?X-Amz-Algorithm=', 'path-style links put the bucket in the path');
SELECT throws_ok($$SELECT plot.presign('GET', 'https://h', 'r', 'bkt', false, 'k', 's', 'x', 0, now())$$,
                 'P0001', 'A signed link lasts between 1 second and 7 days', 'no link without a lifetime');

-- The owner sets up A's bucket ------------------------------------------------------------------
SELECT tests.sign_in('ann');
SELECT is_empty('SELECT 1 FROM api.storage', 'A has no bucket yet');
SELECT throws_ok($$SELECT api.upload_url(repeat('a', 64), 'image/png')$$, 'P0002', NULL,
                 'and nothing can be uploaded until it has one');
SELECT throws_ok($$SELECT api.set_storage('https://s3.us-east-1.amazonaws.com', 'party-a', 'AKIDA')$$, '23502',
                 'Enter the secret key', 'a new bucket needs its secret key');
SELECT lives_ok($$SELECT api.set_storage('https://s3.us-east-1.amazonaws.com/', 'party-a', 'AKIDA', 'secret-a',
                                         prefix => 'plot/')$$, 'the owner sets A''s bucket');
SELECT results_eq('SELECT endpoint, bucket, access_key_id, has_secret FROM api.storage',
                  $$VALUES ('https://s3.us-east-1.amazonaws.com', 'party-a', 'AKIDA', true)$$,
                  'it shows without its secret');
SELECT is_empty($$SELECT 1 FROM information_schema.columns
                   WHERE table_schema = 'api' AND (column_name LIKE '%secret_access%' OR column_name = 'api_key')$$,
                'no published view has a secret column');
SELECT lives_ok($$SELECT api.set_storage('https://s3.us-east-1.amazonaws.com', 'party-a2', 'AKIDA', prefix => 'plot/')$$,
                'changing the bucket keeps the saved secret');
SELECT throws_ok('SELECT secret_access_key FROM plot.storage', '42501', NULL, 'nobody signed in can read the table');

-- The OpenRouter key -------------------------------------------------------------------------------
SELECT throws_ok($$SELECT api.set_openrouter_key('short')$$, '23514', NULL, 'a key looks like a key');
SELECT lives_ok($$SELECT api.set_openrouter_key('sk-or-v1-0123456789abcdef0123')$$, 'the owner sets A''s OpenRouter key');
SELECT results_eq('SELECT has_storage, has_openrouter_key FROM api.workspace', $$VALUES (true, true)$$,
                  'the workspace shows both are set');
SELECT throws_ok('SELECT plot.openrouter_key_for(1)', '42501', NULL, 'and nobody signed in can read the key');

-- An editor uploads, but changes no settings -------------------------------------------------------
SELECT tests.sign_in('ed');
SELECT matches(api.upload_url(repeat('b', 64), 'image/PNG') ->> 'key', '^plot/images/b{64}\.png$',
               'an upload is named by its SHA-256 under the workspace prefix');
SELECT matches(api.upload_url(repeat('b', 64), 'image/png') ->> 'url',
               '^https://party-a2\.s3\.us-east-1\.amazonaws\.com/plot/images/b{64}\.png\?.*X-Amz-Credential=AKIDA%2F',
               'and comes with a link to A''s bucket');
SELECT throws_ok($$SELECT api.upload_url('../../etc', 'image/png')$$, '22023', NULL, 'a key is always a SHA-256');
SELECT throws_ok($$SELECT api.upload_url(repeat('c', 64), 'text/html')$$, '22023', NULL, 'only media can be uploaded');
SELECT is_empty('SELECT 1 FROM api.storage', 'the editor doesn''t see the bucket settings');
SELECT throws_ok($$SELECT api.set_openrouter_key('sk-or-v1-mine-0123456789abcdef')$$, '42501', NULL,
                 'nor changes the OpenRouter key');
SELECT throws_ok($$SELECT plot.sign_url(1, 'GET', 'x')$$, '42501', NULL,
                 'nor signs links for a workspace of their choosing');

SELECT tests.sign_in('vi');
SELECT throws_ok($$SELECT api.upload_url(repeat('a', 64), 'image/png')$$, '42501', NULL, 'a viewer uploads nothing');

SELECT tests.sign_in('bea');
SELECT throws_ok($$SELECT api.upload_url(repeat('a', 64), 'image/png')$$, 'P0002', NULL,
                 'B can''t upload into A''s bucket');
SELECT results_eq('SELECT has_storage, has_openrouter_key FROM api.workspace', $$VALUES (false, false)$$,
                  'nor use A''s key');

SELECT tests.act_as('partyplot_worker');
SELECT is(plot.openrouter_key_for(tests.id('ws_a')::bigint), 'sk-or-v1-0123456789abcdef0123',
          'the worker sends A''s generations with A''s key');

SELECT tests.sign_in('ann');
SELECT lives_ok($$SELECT api.set_openrouter_key('')$$, 'an empty key removes it');
SELECT results_eq('SELECT has_openrouter_key FROM api.workspace', $$VALUES (false)$$, 'and it is gone');

SELECT * FROM finish();
ROLLBACK;
