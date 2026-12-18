-- Sign-in (002-sign-in.sql): passkeyd's functions, the tokens they give, invites, refresh, and who may do what.
BEGIN;
\ir setup.psql
SELECT plan(23);

-- A passkey for a, saved the way passkeyd does after checking it.
INSERT INTO auth_private.passkeys (credential_id, user_id, credential)
  VALUES ('\x0a'::bytea, tests.id('a')::uuid, '{"n": 1}');

-- passkeyd ---------------------------------------------------------------------------------------
SELECT tests.act_as('partyplot_passkey');
SELECT ok(auth_private.pk_login('\x0a'::bytea, '{"n": 2}') ->> 'token' IS NOT NULL, 'a passkey signs in');
SELECT is(tests.claims(auth_private.pk_login('\x0a'::bytea, '{"n": 3}') ->> 'token') - 'iat' - 'exp',
          jsonb_build_object('iss', 'partyplot', 'sub', tests.id('a'), 'role', 'partyplot_editor', 'email', 'a@example.com',
                             'name', 'Ann', 'workspace_id', tests.id('ws_a')::bigint, 'workspace', 'Test A'),
          'the token names the account, its role and its workspace');
SELECT ok(auth_private.pk_login('\x0b'::bytea, '{}') IS NULL, 'an unknown passkey gets nothing');
SELECT throws_ok('SELECT * FROM auth_private.users', '42501', NULL, 'passkeyd can''t read the accounts');
SELECT throws_ok('SELECT auth_private.token_for(NULL::auth_private.users)', '42501', NULL, 'nor make tokens itself');

SELECT tests.sign_out();
SELECT is((SELECT credential FROM auth_private.passkeys WHERE credential_id = '\x0a'), '{"n": 3}'::jsonb,
          'each sign-in saves the passkey''s new record');
SELECT ok((SELECT last_login IS NOT NULL FROM auth_private.users WHERE id = tests.id('a')::uuid), 'and the time');

-- The token is signed with the key file's key.
SELECT is((SELECT split_part(t, '.', 3) FROM (SELECT auth_private.token_for(u) t FROM auth_private.users u
                                               WHERE id = tests.id('a')::uuid) s),
          (SELECT auth_private.b64url(hmac(convert_to(split_part(t, '.', 1) || '.' || split_part(t, '.', 2), 'UTF8'),
                                           convert_to(auth_private.jwt_key(), 'UTF8'), 'sha256'))
             FROM (SELECT auth_private.token_for(u) t FROM auth_private.users u WHERE id = tests.id('a')::uuid) s),
          'tokens are signed with the key from jwt_key_file');

UPDATE auth_private.users SET active = false WHERE id = tests.id('a')::uuid;
SELECT tests.act_as('partyplot_passkey');
SELECT ok(auth_private.pk_login('\x0a'::bytea, '{}') IS NULL, 'a turned-off account can''t sign in');
SELECT tests.sign_out();
UPDATE auth_private.users SET active = true WHERE id = tests.id('a')::uuid;

-- Invites ----------------------------------------------------------------------------------------
SELECT tests.sign_in('boss');
SELECT matches(api.create_passkey_invite(tests.id('b')::uuid) ->> 'url',
               '^https://studio\.mayulienterprises\.com/#/passkey-invite\?token=[A-Za-z0-9_-]{43}$',
               'the superadmin makes an invite link');
SELECT tests.sign_out();
INSERT INTO tests.fx
  SELECT 'invite', (auth_private.invite(tests.id('b')::uuid, 'test') ->> 'url');
UPDATE tests.fx SET id = split_part(id, 'token=', 2) WHERE name = 'invite';
SELECT is((SELECT count(*)::int FROM auth_private.passkey_invites WHERE user_id = tests.id('b')::uuid AND used_at IS NULL),
          1, 'a new link replaces the open one');

SELECT tests.act_as('partyplot_passkey');
SELECT is((SELECT email FROM auth_private.pk_user_by_invite(tests.id('invite'))), 'b@example.com',
          'the link finds its account');
SELECT is(tests.claims(auth_private.pk_add(tests.id('b')::uuid, '\x0c'::bytea, '{}', tests.id('invite')) ->> 'token')
            ->> 'workspace', 'Test B', 'saving the passkey signs in, in the account''s workspace');
SELECT is_empty(format('SELECT * FROM auth_private.pk_user_by_invite(%L)', tests.id('invite')), 'the link works once');
SELECT throws_ok(format('SELECT auth_private.pk_add(%L, ''\x0d''::bytea, ''{}'', %L)', tests.id('b'), tests.id('invite')),
                 'P0001', 'invite is not valid', 'a used link can''t add another passkey');
SELECT throws_ok(format('SELECT auth_private.pk_add(%L, ''\x0d''::bytea, ''{}'', %L)', tests.id('a'), 'made-up'),
                 'P0001', 'invite is not valid', 'nor can a made-up one');

SELECT tests.sign_in('a');
SELECT throws_ok(format('SELECT api.create_passkey_invite(%L)', tests.id('b')), '42501', NULL,
                 'an editor can''t make invite links');
SELECT throws_ok('SELECT * FROM api.users', '42501', NULL, 'or see the accounts');

-- Refresh ----------------------------------------------------------------------------------------
SELECT is(tests.claims(api.refresh() ->> 'token') ->> 'email', 'a@example.com', 'refresh gives a fresh token');
SELECT tests.sign_out();
UPDATE auth_private.users SET name = 'Ann B' WHERE id = tests.id('a')::uuid;
SELECT tests.sign_in('a');
SELECT is(tests.claims(api.refresh() ->> 'token') ->> 'name', 'Ann B', 'with the account''s current name');
SELECT tests.sign_out();
DELETE FROM auth_private.users WHERE id = tests.id('a')::uuid;
SELECT set_config('request.jwt.claims', json_build_object('iss', 'partyplot', 'sub', tests.id('a'))::text, true);
SELECT is(api.refresh() ->> 'message', 'Please sign in again', 'a removed account is signed out');

SELECT tests.act_as('partyplot_anon');
SELECT throws_ok('SELECT api.refresh()', '42501', NULL, 'without signing in, there is nothing to refresh');

-- Lockout ----------------------------------------------------------------------------------------
SELECT tests.sign_out();
SELECT throws_ok(format('UPDATE auth_private.users SET active = false WHERE id = %L', tests.id('boss')),
                 '23514', 'There must always be an active superadmin', 'the last superadmin can''t be turned off');

SELECT * FROM finish();
ROLLBACK;
