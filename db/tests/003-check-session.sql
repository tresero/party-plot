-- The per-request check (api.check_session, 003-sign-in.sql): a token is only as good as its account and its
-- membership are now.
BEGIN;
\ir setup.psql
SELECT plan(8);

CREATE FUNCTION tests.as_request(p_path text) RETURNS void
  LANGUAGE sql
AS $$ SELECT tests.set('request.path', p_path) $$;
GRANT EXECUTE ON FUNCTION tests.as_request(text) TO partyplot_anon, partyplot_member;

SELECT tests.sign_in('ed');
SELECT tests.as_request('/series');
SELECT lives_ok('SELECT api.check_session()', 'a current token passes');

SELECT tests.set('request.jwt.claims', (tests.claims_of('ed') || jsonb_build_object('workspace_id', tests.id('ws_b')::bigint))::text);
SELECT throws_ok('SELECT api.check_session()', 'PT401', NULL, 'a token for a workspace they''re not in fails');

SELECT tests.set('request.jwt.claims', (tests.claims_of('ed') || '{"iss": "elsewhere"}')::text);
SELECT throws_ok('SELECT api.check_session()', 'PT401', NULL, 'a token from another issuer fails');

SELECT tests.sign_out();
DELETE FROM plot.member WHERE user_id = tests.id('ed')::uuid;
SELECT tests.sign_in('ed', 'ws_a');
SELECT throws_ok('SELECT api.check_session()', 'PT401', NULL, 'taken out of the workspace, their token for it fails');
SELECT tests.as_request('/rpc/refresh');
SELECT lives_ok('SELECT api.check_session()', 'but it can still refresh');
SELECT is(tests.claims(api.refresh() ->> 'token') ->> 'workspace_id', NULL, 'into no workspace at all');

SELECT tests.sign_out();
UPDATE auth_private.users SET active = false WHERE id = tests.id('vi')::uuid;
SELECT tests.sign_in('vi');
SELECT tests.as_request('/series');
SELECT throws_ok('SELECT api.check_session()', 'PT401', 'Please sign in again', 'a turned-off account''s token fails');

SELECT tests.act_as('partyplot_anon');
SELECT tests.as_request('/rpc/anything');
SELECT lives_ok('SELECT api.check_session()', 'requests without a token pass (they can only reach what partyplot_anon may)');

SELECT * FROM finish();
ROLLBACK;
