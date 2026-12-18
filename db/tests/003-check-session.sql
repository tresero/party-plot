-- The per-request check (003-check-session.sql): a token is only as good as its account is now.
BEGIN;
\ir setup.psql
SELECT plan(10);

CREATE FUNCTION tests.as_request(p_path text) RETURNS void
  LANGUAGE sql
AS $$ SELECT tests.set('request.path', p_path) $$;
GRANT EXECUTE ON FUNCTION tests.as_request(text) TO partyplot_anon, partyplot_editor;

SELECT tests.sign_in('a');
SELECT tests.as_request('/workspace');
SELECT lives_ok('SELECT api.check_session()', 'a current token passes');

SELECT tests.sign_out();
UPDATE auth_private.users SET active = false WHERE id = tests.id('b')::uuid;
SELECT tests.set('tests.b_claims', (SELECT tests.claims(auth_private.token_for(u))::text FROM auth_private.users u
                                      WHERE id = tests.id('b')::uuid));
SELECT tests.sign_in('a');
SELECT tests.set('request.jwt.claims', current_setting('tests.b_claims'));
SELECT throws_ok('SELECT api.check_session()', 'PT401', 'Please sign in again', 'a turned-off account''s token fails');

SELECT tests.sign_in('a');
SELECT tests.set('request.jwt.claims', (current_setting('request.jwt.claims')::jsonb
                  || '{"role": "partyplot_superadmin"}')::text);
SELECT throws_ok('SELECT api.check_session()', 'PT401', NULL, 'a token claiming a role the account doesn''t have fails');

SELECT tests.sign_in('a');
SELECT tests.set('request.jwt.claims', (current_setting('request.jwt.claims')::jsonb
                  || jsonb_build_object('workspace_id', tests.id('ws_b')::bigint))::text);
SELECT throws_ok('SELECT api.check_session()', 'PT401', NULL, 'an editor''s token for another workspace fails');

SELECT tests.sign_in('a');
SELECT tests.set('request.jwt.claims', (current_setting('request.jwt.claims')::jsonb || '{"iss": "elsewhere"}')::text);
SELECT throws_ok('SELECT api.check_session()', 'PT401', NULL, 'a token from another issuer fails');

-- The superadmin switches in one tab; the other tab's token is for the old workspace.
SELECT tests.sign_in('boss');
SELECT tests.set('tests.old_claims', current_setting('request.jwt.claims'));
SELECT ok(api.switch_workspace(tests.id('ws_b')::bigint) ->> 'token' IS NOT NULL, 'the superadmin switches to B');
SELECT tests.set('request.jwt.claims', current_setting('tests.old_claims'));
SELECT throws_ok('SELECT api.check_session()', 'PT401', NULL, 'the old tab''s token for A no longer reads anything');
SELECT tests.as_request('/rpc/refresh');
SELECT lives_ok('SELECT api.check_session()', 'but it can still refresh');
SELECT is(tests.claims(api.refresh() ->> 'token') ->> 'workspace', 'Test B', 'and gets a token for B');

SELECT tests.act_as('partyplot_anon');
SELECT tests.as_request('/rpc/anything');
SELECT lives_ok('SELECT api.check_session()', 'requests without a token pass (they can only reach what partyplot_anon may)');

SELECT * FROM finish();
ROLLBACK;
