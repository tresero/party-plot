-- Companies kept apart (001-workspaces.sql): an editor sees, adds and changes only their own workspace's rows, can't
-- link to another workspace's rows, and can't delete; the superadmin works in one workspace at a time and switches.
-- Checked on two throwaway workspace tables made the way every real one is (plot.keep_workspace_apart).
BEGIN;
\ir setup.psql
SELECT plan(30);

CREATE TABLE plot.t_book (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace,
  title      text NOT NULL,
  UNIQUE (workspace_id, id)
);
CREATE TABLE plot.t_edition (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id bigint NOT NULL DEFAULT plot.current_workspace() REFERENCES plot.workspace,
  book_id    bigint NOT NULL,
  format     text NOT NULL,
  FOREIGN KEY (workspace_id, book_id) REFERENCES plot.t_book (workspace_id, id)
);
SELECT plot.keep_workspace_apart('plot.t_book');
SELECT plot.keep_workspace_apart('plot.t_edition');
INSERT INTO plot.t_book (workspace_id, title)
  VALUES (tests.id('ws_a')::bigint, 'A Book'), (tests.id('ws_b')::bigint, 'B Book');
INSERT INTO tests.fx SELECT 'a_book', id::text FROM plot.t_book WHERE title = 'A Book';
INSERT INTO tests.fx SELECT 'b_book', id::text FROM plot.t_book WHERE title = 'B Book';

-- An editor -------------------------------------------------------------------------------------
SELECT tests.sign_in('a');

SELECT results_eq('SELECT title FROM plot.t_book', $$VALUES ('A Book')$$, 'a lists only A''s books');
SELECT is_empty(format('SELECT 1 FROM plot.t_book WHERE id = %s', tests.id('b_book')), 'a cannot open B''s book by id');
SELECT results_eq('SELECT name FROM api.workspace', $$VALUES ('Test A')$$, 'a sees only their own workspace');

SELECT lives_ok($$INSERT INTO plot.t_book (title) VALUES ('A Second')$$, 'a adds a book');
SELECT is((SELECT workspace_id::text FROM plot.t_book WHERE title = 'A Second'), tests.id('ws_a'),
          'and it belongs to A without saying so');
SELECT throws_ok(format('INSERT INTO plot.t_book (workspace_id, title) VALUES (%s, ''Planted'')', tests.id('ws_b')),
                 '42501', NULL, 'a cannot add a book to B');
SELECT is_empty(format('UPDATE plot.t_book SET title = ''Taken'' WHERE id = %s RETURNING id', tests.id('b_book')),
                'a cannot rename B''s book');
SELECT throws_ok(format('UPDATE plot.t_book SET workspace_id = %s WHERE id = %s', tests.id('ws_b'), tests.id('a_book')),
                 '42501', NULL, 'a cannot move a book to B');
SELECT lives_ok(format('INSERT INTO plot.t_edition (book_id, format) VALUES (%s, ''ebook'')', tests.id('a_book')),
                'a adds an edition to their own book');
SELECT throws_ok(format('INSERT INTO plot.t_edition (book_id, format) VALUES (%s, ''ebook'')', tests.id('b_book')),
                 '23503', NULL, 'a cannot add an edition to B''s book, even knowing its id');
SELECT throws_ok(format('DELETE FROM plot.t_book WHERE id = %s', tests.id('a_book')),
                 '42501', NULL, 'a cannot delete, even their own book');
SELECT throws_ok($$INSERT INTO api.workspace (name) VALUES ('Mine')$$, '42501', NULL, 'a cannot add a workspace');
SELECT throws_ok($$UPDATE api.workspace SET notes = 'x'$$, '42501', NULL, 'a cannot change a workspace');
SELECT throws_ok(format('SELECT api.switch_workspace(%s)', tests.id('ws_b')),
                 '42501', 'Only the superadmin can switch workspaces', 'a cannot switch to B');

-- Another editor, the other way round -----------------------------------------------------------
SELECT tests.sign_in('b');
SELECT results_eq('SELECT title FROM plot.t_book', $$VALUES ('B Book')$$, 'b lists only B''s books');
SELECT is_empty('SELECT 1 FROM plot.t_edition', 'b sees none of A''s editions');

-- The superadmin --------------------------------------------------------------------------------
SELECT tests.sign_in('boss');
SELECT results_eq('SELECT title FROM plot.t_book ORDER BY title', $$VALUES ('A Book'), ('A Second')$$,
                  'the superadmin, in A, lists only A''s books');
SELECT results_eq('SELECT name FROM api.workspace WHERE name LIKE ''Test %'' ORDER BY name',
                  $$VALUES ('Test A'), ('Test B')$$, 'and sees every workspace, to switch');
SELECT throws_ok(format('INSERT INTO plot.t_edition (book_id, format) VALUES (%s, ''ebook'')', tests.id('b_book')),
                 '23503', NULL, 'and cannot link A''s rows to B''s either');
SELECT lives_ok($$DELETE FROM plot.t_book WHERE title = 'A Second'$$, 'the superadmin deletes');

SELECT is(tests.claims((api.switch_workspace(tests.id('ws_b')::bigint) ->> 'token'))->>'workspace_id',
          tests.id('ws_b'), 'switching to B gives a token for B');
SELECT tests.sign_in('boss');
SELECT results_eq('SELECT title FROM plot.t_book', $$VALUES ('B Book')$$, 'then the superadmin lists only B''s books');
SELECT lives_ok($$INSERT INTO plot.t_book (title) VALUES ('B Second')$$, 'and adds to B');
SELECT throws_ok('SELECT api.switch_workspace(-1)', 'P0002', 'There is no such workspace', 'no switching to a workspace that isn''t there');
SELECT lives_ok($$INSERT INTO api.workspace (name) VALUES ('Test C')$$, 'the superadmin adds a workspace');

-- Nobody signed in, and the table check --------------------------------------------------------
SELECT tests.act_as('partyplot_anon');
SELECT throws_ok('SELECT 1 FROM api.workspace', '42501', NULL, 'without signing in, no workspaces');
SELECT tests.sign_in('a');
SELECT tests.set('request.jwt.claims', '{"iss": "partyplot", "role": "partyplot_editor"}');
SELECT is_empty('SELECT 1 FROM plot.t_book', 'a token without a workspace reads no rows');

SELECT tests.sign_out();
SELECT is((SELECT workspace_id::text FROM plot.t_book WHERE title = 'B Second'), tests.id('ws_b'),
          'what the superadmin added in B is B''s');
SELECT is((SELECT title FROM plot.t_book WHERE id = tests.id('b_book')::bigint), 'B Book', 'B''s book kept its title');

CREATE TABLE plot.t_loose (id int);
SELECT throws_ok($$SELECT plot.keep_workspace_apart('plot.t_loose')$$, 'P0001', NULL,
                 'a table without workspace_id can''t be made a workspace table');

SELECT * FROM finish();
ROLLBACK;
