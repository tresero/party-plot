-- Signing in (001-accounts.sql, 003-sign-in.sql): passkeyd's functions, the token, invites, api.me, refresh and
-- switching workspaces.
BEGIN;
\ir setup.psql
SELECT plan(27);

-- ed also works in B, which they used last.
INSERT INTO plot.member (workspace_id, user_id, role_id, last_used_at)
  VALUES (tests.id('ws_b')::bigint, tests.id('ed')::uuid, tests.role('ws_b', 'Viewer'), now());
-- A passkey for ed, saved the way passkeyd does after checking it.
INSERT INTO auth_private.passkeys (credential_id, user_id, credential) VALUES ('\x0a'::bytea, tests.id('ed')::uuid, '{"n": 1}');

-- passkeyd ---------------------------------------------------------------------------------------
SELECT tests.act_as('partyplot_passkey');
SELECT is(tests.claims(auth_private.pk_login('\x0a'::bytea, '{"n": 2}') ->> 'token') - 'iat' - 'exp',
          jsonb_build_object('iss', 'partyplot', 'sub', tests.id('ed'), 'role', 'partyplot_member',
                             'workspace_id', tests.id('ws_b')::bigint),
          'a passkey signs in: the token says who, and the workspace they used last');
SELECT ok(auth_private.pk_login('\x0b'::bytea, '{}') IS NULL, 'an unknown passkey gets nothing');
SELECT throws_ok('SELECT * FROM auth_private.users', '42501', NULL, 'passkeyd can''t read the accounts');
SELECT throws_ok('SELECT auth_private.token_for(NULL::auth_private.users, 1)', '42501', NULL, 'nor make tokens itself');

SELECT tests.sign_out();
SELECT is((SELECT credential FROM auth_private.passkeys WHERE credential_id = '\x0a'), '{"n": 2}'::jsonb,
          'each sign-in saves the passkey''s new record');
SELECT ok((SELECT last_login IS NOT NULL FROM auth_private.users WHERE id = tests.id('ed')::uuid), 'and the time');
SELECT is((SELECT split_part(t, '.', 3) FROM (SELECT auth_private.token_for(u, NULL) t FROM auth_private.users u
                                               WHERE id = tests.id('ed')::uuid) s),
          (SELECT auth_private.b64url(hmac(convert_to(split_part(t, '.', 1) || '.' || split_part(t, '.', 2), 'UTF8'),
                                           convert_to(auth_private.jwt_key(), 'UTF8'), 'sha256'))
             FROM (SELECT auth_private.token_for(u, NULL) t FROM auth_private.users u WHERE id = tests.id('ed')::uuid) s),
          'tokens are signed with the key from jwt_key_file');

UPDATE auth_private.users SET active = false WHERE id = tests.id('ed')::uuid;
SELECT tests.act_as('partyplot_passkey');
SELECT ok(auth_private.pk_login('\x0a'::bytea, '{}') IS NULL, 'a turned-off account can''t sign in');
SELECT tests.sign_out();
UPDATE auth_private.users SET active = true WHERE id = tests.id('ed')::uuid;

-- Invites ----------------------------------------------------------------------------------------
INSERT INTO tests.fx SELECT 'old_invite', split_part(auth_private.invite(tests.id('vi')::uuid, 'test') ->> 'url', 'token=', 2);
SELECT matches(auth_private.invite(tests.id('vi')::uuid, 'test') ->> 'url',
               '^https://studio\.mayulienterprises\.com/#/passkey-invite\?token=[A-Za-z0-9_-]{43}$',
               'an invite is a link to the site');
INSERT INTO tests.fx SELECT 'invite', split_part(auth_private.invite(tests.id('vi')::uuid, 'test') ->> 'url', 'token=', 2);
SELECT is((SELECT count(*)::int FROM auth_private.passkey_invites WHERE user_id = tests.id('vi')::uuid AND used_at IS NULL),
          1, 'a new link replaces the open one');

SELECT tests.act_as('partyplot_passkey');
SELECT is_empty(format('SELECT * FROM auth_private.pk_user_by_invite(%L)', tests.id('old_invite')),
                'so the old link no longer works');
SELECT is((SELECT email FROM auth_private.pk_user_by_invite(tests.id('invite'))), 'vi@example.com',
          'the link finds its account');
SELECT is((tests.claims(auth_private.pk_add(tests.id('vi')::uuid, '\x0c'::bytea, '{}', tests.id('invite')) ->> 'token')
            ->> 'workspace_id')::bigint, tests.id('ws_a')::bigint, 'saving the passkey signs in, in their workspace');
SELECT is_empty(format('SELECT * FROM auth_private.pk_user_by_invite(%L)', tests.id('invite')), 'the link works once');
SELECT throws_ok(format('SELECT auth_private.pk_add(%L, ''\x0d''::bytea, ''{}'', %L)', tests.id('vi'), tests.id('invite')),
                 'P0001', 'invite is not valid', 'a used link can''t add another passkey');
SELECT throws_ok(format('SELECT auth_private.pk_add(%L, ''\x0d''::bytea, ''{}'', %L)', tests.id('ed'), 'made-up'),
                 'P0001', 'invite is not valid', 'nor can a made-up one');

-- api.me -----------------------------------------------------------------------------------------
SELECT tests.sign_in('ed', 'ws_a');
SELECT is(api.me()::jsonb - 'id' - 'workspaces',
          jsonb_build_object('email', 'ed@example.com', 'name', 'Ed', 'platform_admin', false,
                             'workspace_id', tests.id('ws_a')::bigint, 'permissions', '["edit", "generate"]'::jsonb),
          'api.me: who, where, and what their role there allows');
SELECT is(api.me()::jsonb -> 'workspaces',
          jsonb_build_array(jsonb_build_object('id', tests.id('ws_a')::bigint, 'name', 'Test A', 'role', 'Editor'),
                            jsonb_build_object('id', tests.id('ws_b')::bigint, 'name', 'Test B', 'role', 'Viewer')),
          'and every workspace they belong to, with their role in each');
SELECT tests.sign_in('root');
SELECT is((api.me()::jsonb ->> 'platform_admin')::boolean, true, 'a platform admin is told so');
SELECT is(api.me()::jsonb -> 'permissions', '[]'::jsonb, 'but gets no permissions in workspaces they''re not in');

-- Switching and refresh --------------------------------------------------------------------------
SELECT tests.sign_in('ed', 'ws_b');
SELECT is((tests.claims(api.switch_workspace(tests.id('ws_a')::bigint) ->> 'token') ->> 'workspace_id')::bigint,
          tests.id('ws_a')::bigint, 'ed switches to A');
SELECT tests.sign_out();
SELECT is(auth_private.last_workspace(tests.id('ed')::uuid), tests.id('ws_a')::bigint,
          'which is where the next sign-in starts');
SELECT tests.sign_in('ed', 'ws_b');
SELECT is((tests.claims(api.refresh() ->> 'token') ->> 'workspace_id')::bigint, tests.id('ws_b')::bigint,
          'refresh keeps the workspace a tab is in');
SELECT tests.sign_out();
DELETE FROM plot.member WHERE user_id = tests.id('ed')::uuid AND workspace_id = tests.id('ws_b')::bigint;
SELECT tests.set('request.jwt.claims', tests.claims_of('ed', 'ws_b')::text);
SET LOCAL ROLE partyplot_member;
SELECT is((tests.claims(api.refresh() ->> 'token') ->> 'workspace_id')::bigint, tests.id('ws_a')::bigint,
          'unless they were taken out of it: then the one they used last');
SELECT tests.sign_out();
DELETE FROM plot.member WHERE user_id = tests.id('ed')::uuid;
DELETE FROM auth_private.users WHERE id = tests.id('ed')::uuid;
SELECT tests.set('request.jwt.claims', json_build_object('iss', 'partyplot', 'sub', tests.id('ed'))::text);
SELECT is(api.refresh() ->> 'message', 'Please sign in again', 'a removed account is signed out');

SELECT tests.act_as('partyplot_anon');
SELECT throws_ok('SELECT api.refresh()', '42501', NULL, 'without signing in, there is nothing to refresh');

-- Lockout ----------------------------------------------------------------------------------------
SELECT tests.sign_out();
SELECT throws_ok(format('UPDATE auth_private.users SET platform_admin = false WHERE id = %L', tests.id('root')),
                 '23514', 'There must always be an active platform admin', 'the last platform admin stays one');

SELECT * FROM finish();
ROLLBACK;
