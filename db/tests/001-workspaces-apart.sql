-- Workspaces kept apart, and roles deciding what each member may do (002-workspaces.sql). Checked on two throwaway
-- workspace tables made the way every real one is (plot.keep_workspace_apart).
BEGIN;
\ir setup.psql
SELECT plan(34);

CREATE TABLE plot.t_book (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace ON DELETE CASCADE,
  title        text NOT NULL,
  UNIQUE (workspace_id, id)
);
CREATE TABLE plot.t_edition (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace ON DELETE CASCADE,
  book_id      bigint NOT NULL,
  format       text NOT NULL,
  FOREIGN KEY (workspace_id, book_id) REFERENCES plot.t_book (workspace_id, id)
);
SELECT plot.keep_workspace_apart('plot.t_book');
SELECT plot.keep_workspace_apart('plot.t_edition');
INSERT INTO plot.t_book (workspace_id, title)
  VALUES (tests.id('ws_a')::bigint, 'A Book'), (tests.id('ws_b')::bigint, 'B Book');
INSERT INTO tests.fx SELECT 'a_book', id::text FROM plot.t_book WHERE title = 'A Book';
INSERT INTO tests.fx SELECT 'b_book', id::text FROM plot.t_book WHERE title = 'B Book';

-- Apart ------------------------------------------------------------------------------------------
SELECT tests.sign_in('ed');
SELECT results_eq('SELECT title FROM plot.t_book', $$VALUES ('A Book')$$, 'ed lists only A''s books');
SELECT is_empty(format('SELECT 1 FROM plot.t_book WHERE id = %s', tests.id('b_book')), 'nor opens B''s by id');
SELECT results_eq('SELECT name FROM api.workspace', $$VALUES ('Test A')$$, 'and sees only workspace A');
SELECT throws_ok(format('INSERT INTO plot.t_book (workspace_id, title) VALUES (%s, ''Planted'')', tests.id('ws_b')),
                 '42501', NULL, 'ed cannot add a book to B');
SELECT is_empty(format('UPDATE plot.t_book SET title = ''Taken'' WHERE id = %s RETURNING id', tests.id('b_book')),
                'nor rename B''s book');
SELECT throws_ok(format('UPDATE plot.t_book SET workspace_id = %s WHERE id = %s', tests.id('ws_b'), tests.id('a_book')),
                 '42501', NULL, 'nor move a book to B');
SELECT throws_ok(format('INSERT INTO plot.t_edition (book_id, format) VALUES (%s, ''ebook'')', tests.id('b_book')),
                 '23503', NULL, 'nor point at B''s book, even knowing its id');
SELECT throws_ok(format('SELECT api.switch_workspace(%s)', tests.id('ws_b')),
                 '42501', 'You are not a member of that workspace', 'nor work in B');

SELECT tests.sign_in('bea');
SELECT results_eq('SELECT title FROM plot.t_book', $$VALUES ('B Book')$$, 'bea, owner of B, lists only B''s books');
SELECT is_empty(format('DELETE FROM plot.t_book WHERE id = %s RETURNING id', tests.id('a_book')),
                'and cannot delete A''s, owner or not');

SELECT tests.sign_in('root');
SELECT is_empty('SELECT 1 FROM plot.t_book', 'a platform admin who is no member sees no workspace''s work');

-- Editor: edit, no delete ------------------------------------------------------------------------
SELECT tests.sign_in('ed');
SELECT lives_ok($$INSERT INTO plot.t_book (title) VALUES ('Ed''s')$$, 'the editor adds a book');
SELECT is((SELECT workspace_id::text FROM plot.t_book WHERE title = 'Ed''s'), tests.id('ws_a'),
          'and it belongs to A without saying so');
SELECT isnt_empty(format('UPDATE plot.t_book SET title = ''A Book'' WHERE id = %s RETURNING id', tests.id('a_book')),
                  'and changes one');
SELECT lives_ok(format('INSERT INTO plot.t_edition (book_id, format) VALUES (%s, ''ebook'')', tests.id('a_book')),
                'and adds an edition to it');
SELECT is_empty(format('DELETE FROM plot.t_book WHERE id = %s RETURNING id', tests.id('a_book')),
                'but deletes nothing: the Editor role has no delete');
SELECT is(plot.can('delete'), false, 'plot.can says so');
SELECT throws_ok('SELECT plot.require(''delete'')', '42501', 'Your role in this workspace doesn''t allow this',
                 'and plot.require refuses with a reason');
SELECT is_empty(format('UPDATE plot.workspace SET name = ''Mine'' WHERE id = %s RETURNING id', tests.id('ws_a')),
                'nor renames the workspace (settings)');

-- Viewer: sees, changes nothing ------------------------------------------------------------------
SELECT tests.sign_in('vi');
SELECT results_eq('SELECT count(*)::int FROM plot.t_book', ARRAY[2], 'the viewer sees A''s books');
SELECT throws_ok($$INSERT INTO plot.t_book (title) VALUES ('Vi''s')$$, '42501', NULL, 'but adds none');
SELECT is_empty(format('UPDATE plot.t_book SET title = ''x'' WHERE id = %s RETURNING id', tests.id('a_book')),
                'and changes none');

-- Owner: everything ------------------------------------------------------------------------------
SELECT tests.sign_in('ann');
SELECT isnt_empty($$DELETE FROM plot.t_edition RETURNING id$$, 'the owner deletes an edition');
SELECT isnt_empty(format('DELETE FROM plot.t_book WHERE id = %s RETURNING id', tests.id('a_book')),
                  'and a book');
SELECT isnt_empty(format('UPDATE plot.workspace SET notes = ''ours'' WHERE id = %s RETURNING id', tests.id('ws_a')),
                  'and changes the workspace');

-- Roles are data -----------------------------------------------------------------------------------
SELECT lives_ok(format('UPDATE plot.role SET permissions = ''{edit,delete}'' WHERE id = %s',
                       tests.role('ws_a', 'Editor')), 'the owner lets editors delete');
SELECT tests.sign_in('ed');
SELECT isnt_empty($$DELETE FROM plot.t_book WHERE title = 'Ed''s' RETURNING id$$, 'and at once the editor can');
SELECT is_empty(format('UPDATE plot.role SET permissions = ''{edit,delete,members}'' WHERE id = %s RETURNING id',
                       tests.role('ws_a', 'Editor')), 'but can''t give their role more');
SELECT tests.sign_out();
SELECT throws_ok(format('UPDATE plot.role SET permissions = ''{fly}'' WHERE id = %s', tests.role('ws_a', 'Editor')),
                 '23503', 'There is no permission fly', 'a role is made only of known permissions');
SELECT is((SELECT permissions FROM plot.role WHERE id = tests.role('ws_b', 'Owner')),
          ARRAY(SELECT name FROM plot.permission ORDER BY position), 'a new workspace''s Owner role has every permission');

-- Nobody locks a workspace out -------------------------------------------------------------------
SELECT tests.sign_in('ann');
SELECT throws_ok(format('UPDATE plot.member SET role_id = %s WHERE user_id = %L', tests.role('ws_a', 'Viewer'),
                        tests.id('ann')),
                 '23514', 'Someone in the workspace must keep a role that can manage its people',
                 'the only owner can''t demote herself');
SELECT throws_ok(format('UPDATE plot.role SET permissions = ''{edit}'' WHERE id = %s', tests.role('ws_a', 'Owner')),
                 '23514', NULL, 'nor take the members permission from the only role that has it');
SELECT tests.sign_out();
SELECT throws_ok(format('DELETE FROM auth_private.users WHERE id = %L', tests.id('bea')),
                 '23514', NULL, 'nor can B''s only manager''s account be deleted while B exists');
DELETE FROM plot.workspace WHERE id = tests.id('ws_b')::bigint;
SELECT is_empty(format('SELECT 1 FROM plot.t_book WHERE workspace_id = %s', tests.id('ws_b')),
                'deleting a workspace deletes its work');

SELECT * FROM finish();
ROLLBACK;
