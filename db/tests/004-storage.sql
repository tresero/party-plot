-- Storage (004-storage.sql): links are signed correctly, the secret key never comes back out, and a workspace only
-- ever signs links for its own bucket.
BEGIN;
\ir setup.psql
SELECT plan(19);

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

-- The superadmin sets up A's bucket ------------------------------------------------------------
SELECT tests.sign_in('boss');
SELECT is_empty('SELECT 1 FROM api.storage', 'A has no bucket yet');
SELECT throws_ok($$SELECT api.upload_url(repeat('a', 64), 'image/png')$$, 'P0002', NULL,
                 'and nothing can be uploaded until it has one');
SELECT throws_ok($$SELECT api.set_storage('https://s3.us-east-1.amazonaws.com', 'party-a', 'AKIDA')$$, '23502',
                 'Enter the secret key', 'a new bucket needs its secret key');
SELECT lives_ok($$SELECT api.set_storage('https://s3.us-east-1.amazonaws.com/', 'party-a', 'AKIDA', 'secret-a',
                                         prefix => 'plot/')$$, 'the superadmin sets A''s bucket');
SELECT results_eq('SELECT endpoint, bucket, access_key_id, has_secret FROM api.storage',
                  $$VALUES ('https://s3.us-east-1.amazonaws.com', 'party-a', 'AKIDA', true)$$,
                  'it shows without its secret');
SELECT is_empty($$SELECT 1 FROM information_schema.columns WHERE table_schema = 'api' AND column_name LIKE '%secret_access%'$$,
                'no published view has a secret column');
SELECT lives_ok($$SELECT api.set_storage('https://s3.us-east-1.amazonaws.com', 'party-a2', 'AKIDA', prefix => 'plot/')$$,
                'changing the bucket keeps the saved secret');
SELECT throws_ok('SELECT secret_access_key FROM plot.storage', '42501', NULL, 'the superadmin can''t read the table');

-- An editor in A uploads; B has nothing ---------------------------------------------------------
SELECT tests.sign_in('a');
SELECT matches(api.upload_url(repeat('b', 64), 'image/PNG') ->> 'key', '^plot/images/b{64}\.png$',
               'an upload is named by its SHA-256 under the workspace prefix');
SELECT matches(api.upload_url(repeat('b', 64), 'image/png') ->> 'url',
               '^https://party-a2\.s3\.us-east-1\.amazonaws\.com/plot/images/b{64}\.png\?.*X-Amz-Credential=AKIDA%2F',
               'and comes with a link to A''s bucket');
SELECT throws_ok($$SELECT api.upload_url('../../etc', 'image/png')$$, '22023', NULL, 'a key is always a SHA-256');
SELECT throws_ok($$SELECT api.upload_url(repeat('c', 64), 'text/html')$$, '22023', NULL, 'only media can be uploaded');
SELECT throws_ok('SELECT 1 FROM api.storage', '42501', NULL, 'an editor can''t see the bucket settings');
SELECT throws_ok($$SELECT plot.sign_url(1, 'GET', 'x')$$, '42501', NULL,
                 'an editor can''t sign links for a workspace of their choosing');

SELECT tests.sign_in('b');
SELECT throws_ok($$SELECT api.upload_url(repeat('a', 64), 'image/png')$$, 'P0002', NULL,
                 'B can''t upload into A''s bucket');

SELECT * FROM finish();
ROLLBACK;
