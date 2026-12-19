-- Running a workspace and the server (006-people.sql): inviting, roles, removing people, and what only platform
-- admins may do.
BEGIN;
\ir setup.psql
SELECT plan(30);

-- Members ----------------------------------------------------------------------------------------
SELECT tests.sign_in('ann');
SELECT results_eq('SELECT email, invited FROM api.member ORDER BY email',
                  $$VALUES ('ann@example.com', true), ('ed@example.com', true), ('vi@example.com', true)$$,
                  'the owner sees A''s people (none has made a passkey yet)');
SELECT matches(api.invite_member(' New@Example.com ', 'Nia', tests.role('ws_a', 'Editor'), 25) -> 'invite' ->> 'url',
               'passkey-invite\?token=', 'inviting someone new gives a link to send them');
INSERT INTO tests.fx SELECT 'nia', id::text FROM api.member WHERE email = 'new@example.com';
SELECT results_eq(format('SELECT name, role_id, monthly_limit FROM api.member WHERE id = %L', tests.id('nia')),
                  format('VALUES (''Nia'', %s::bigint, 25.00::numeric)', tests.role('ws_a', 'Editor')),
                  'with the role and limit they were given');
SELECT throws_ok(format('SELECT api.invite_member(''new@example.com'', ''Nia'', %s)', tests.role('ws_a', 'Viewer')),
                 '23505', 'new@example.com is already a member', 'nobody is invited twice');
SELECT throws_ok(format('SELECT api.invite_member(''x@example.com'', ''X'', %s)', tests.role('ws_b', 'Owner')),
                 'P0002', 'There is no such role in this workspace', 'nor given another workspace''s role');

SELECT tests.sign_out();
INSERT INTO auth_private.passkeys (credential_id, user_id, credential) VALUES ('\x0b', tests.id('bea')::uuid, '{}');
SELECT tests.sign_in('ann');
SELECT ok(api.invite_member('bea@example.com', 'Bea', tests.role('ws_a', 'Viewer')) ->> 'invite' IS NULL,
          'someone who already signs in is just added: no link');
SELECT tests.sign_in('bea', 'ws_a');
SELECT results_eq('SELECT name FROM api.workspace', $$VALUES ('Test A')$$, 'and finds A in their list to work in');

SELECT tests.sign_in('ann');
SELECT matches(api.member_invite_link(tests.id('nia')::uuid) ->> 'url', 'token=',
               'a new link for someone who hasn''t signed in yet');
SELECT throws_ok(format('SELECT api.member_invite_link(%L)', tests.id('bea')), '42501',
                 'They have already signed in. If they lost their passkey, a platform admin can send a new link',
                 'but never for someone who has: it would sign in as them everywhere');
SELECT lives_ok(format('SELECT api.set_member(%L, %s, NULL)', tests.id('nia'), tests.role('ws_a', 'Viewer')),
                'the owner changes someone''s role and limit');
SELECT lives_ok(format('SELECT api.remove_member(%L)', tests.id('bea')), 'and takes someone out');
SELECT tests.sign_out();
SELECT ok(EXISTS (SELECT FROM auth_private.users WHERE id = tests.id('bea')::uuid)
          AND EXISTS (SELECT FROM plot.member WHERE user_id = tests.id('bea')::uuid),
          'who keeps their account and their own workspace');

SELECT tests.sign_in('ed');
SELECT throws_ok('SELECT api.invite_member(''y@example.com'', ''Y'', 1)', '42501', NULL, 'an editor invites nobody');
SELECT throws_ok(format('SELECT api.remove_member(%L)', tests.id('vi')), '42501', NULL, 'nor removes anyone');
SELECT results_eq('SELECT count(*)::int FROM api.member', ARRAY[4], 'but sees who works here');

-- Roles ------------------------------------------------------------------------------------------
SELECT throws_ok($$INSERT INTO api.role (name, permissions) VALUES ('Cutter', '{delete}')$$, '42501', NULL,
                 'an editor makes no roles');
SELECT tests.sign_in('ann');
SELECT lives_ok($$INSERT INTO api.role (name, permissions) VALUES ('Cutter', '{delete,edit}')$$, 'the owner makes one');
SELECT results_eq($$SELECT permissions FROM api.role WHERE name = 'Cutter'$$, $$VALUES ('{edit,delete}'::text[])$$,
                  'kept in the order of plot.permission');
SELECT results_eq('SELECT id FROM api.permission ORDER BY position',
                  $$VALUES ('edit'), ('generate'), ('delete'), ('members'), ('settings')$$,
                  'the screens read the permissions from the one list');
SELECT throws_ok(format('DELETE FROM api.role WHERE id = %s', tests.role('ws_a', 'Editor')), '23503', NULL,
                 'a role someone has can''t be deleted');

-- The server -------------------------------------------------------------------------------------
SELECT is_empty('SELECT 1 FROM api.all_workspaces UNION ALL SELECT 1 FROM api.account',
                'a workspace owner sees no other workspace, and no accounts');
SELECT throws_ok('SELECT api.create_workspace(''Mine'', ''ann@example.com'', ''Ann'')', '42501',
                 'Only a platform admin can do this', 'nor starts workspaces');

SELECT tests.sign_in('root');
SELECT results_eq('SELECT name, members, managers FROM api.all_workspaces ORDER BY name',
                  $$VALUES ('Test A', 4, '{ann@example.com}'::text[]), ('Test B', 1, '{bea@example.com}'::text[])$$,
                  'a platform admin sees every workspace and who manages it');
SELECT matches(api.create_workspace('Studio C', 'cy@example.com', 'Cy') -> 'invite' ->> 'url', 'token=',
               'and starts one for someone new, with their invite link');
SELECT results_eq($$SELECT workspaces FROM api.account WHERE email = 'cy@example.com'$$,
                  $$VALUES ('{"Studio C"}'::text[])$$, 'who owns it');
SELECT matches(api.account_invite_link(tests.id('bea')::uuid) ->> 'url', 'token=',
               'a platform admin can give anyone a new link (a lost device)');
SELECT lives_ok(format('UPDATE api.account SET active = false WHERE id = %L', tests.id('vi')), 'and turn an account off');
SELECT isnt_empty($$DELETE FROM api.account WHERE email = 'new@example.com' RETURNING id$$,
                  'and delete an account, taking it out of every workspace');
SELECT isnt_empty($$DELETE FROM api.all_workspaces WHERE name = 'Studio C' RETURNING id$$, 'and delete a workspace');
SELECT is_empty('SELECT 1 FROM plot.series', 'without ever seeing inside one they don''t belong to');

SELECT * FROM finish();
ROLLBACK;
