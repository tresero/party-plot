-- Costs and training (009-costs.sql): estimates are kept with what was queued, what was really paid shows per model
-- and per workspace, and which models train is marked for everyone.
BEGIN;
\ir setup.psql
SELECT plan(13);

INSERT INTO plot.video_model (id, name, data) VALUES ('alibaba/happywan', 'HappyWan', '{}');

SELECT tests.sign_in('ann');
SELECT api.set_storage('http://localhost:9010', 'dev', 'k', 's', path_style => true);
SELECT api.set_openrouter_key('sk-or-v1-0123456789abcdef0123');
INSERT INTO api.series (title) VALUES ('Costs');
INSERT INTO api.element (series_id, kind, name) SELECT id, 'character', 'Marta' FROM api.series;
INSERT INTO api.episode (series_id, number) SELECT id, 1 FROM api.series;
INSERT INTO api.clip (episode_id, number, duration, prompt) SELECT id, 1, 10, 'Marta waits.' FROM api.episode;
INSERT INTO tests.fx SELECT 'c1', id::text FROM api.clip;
INSERT INTO tests.fx SELECT 'marta', id::text FROM api.element;

-- Training --------------------------------------------------------------------------------------
SELECT tests.act_as('partyplot_worker');
SELECT lives_ok($$UPDATE plot.video_model SET trains = true WHERE id = 'alibaba/happywan'$$,
                'the worker records that a model trains');
SELECT tests.sign_in('ed');
SELECT is((SELECT trains FROM api.video_model WHERE id = 'alibaba/happywan'), true, 'and everyone sees it');
SELECT throws_ok($$UPDATE plot.video_model SET trains = false$$, '42501', NULL, 'nobody else changes it');

-- Estimates -------------------------------------------------------------------------------------
SELECT results_eq(format($$SELECT version, estimate FROM api.create_takes(%s,
                    '[{"model": "alibaba/happywan", "resolution": "720p", "estimate": 1.0}, {"model": "alibaba/happywan"}]')$$,
                    tests.id('c1')),
                  $$VALUES (1, 1.0::numeric), (2, NULL)$$, 'a take keeps the estimate it was queued with, if any');
INSERT INTO tests.fx SELECT 'v' || version, id::text FROM api.take;
SELECT is((SELECT estimate FROM api.retry_take(tests.id('v1')::bigint)), 1.0::numeric, 'again keeps it too');
SELECT is((SELECT estimate FROM api.create_takes(tests.id('c1')::bigint, '[{"model": "alibaba/happywan", "estimate": "lots"}]')),
          NULL, 'an estimate that isn''t a number is left out');
SELECT lives_ok(format($$INSERT INTO api.image_job (element_id, model, prompt, n, estimate)
                         VALUES (%s, 'google/x', 'portrait', 2, 0.08)$$, tests.id('marta')),
                'an image job keeps its estimate');
SELECT throws_ok($$UPDATE api.take SET estimate = 0$$, '42501', NULL, 'an estimate never changes afterwards');

-- What was really paid --------------------------------------------------------------------------
SELECT tests.act_as('partyplot_worker');
UPDATE plot.take SET status = 'completed', cost = 1.1, params = '{"duration": 10}' WHERE id = tests.id('v1')::bigint;
UPDATE plot.take SET status = 'completed', cost = 0.9, params = '{"duration": 5}' WHERE id = tests.id('v2')::bigint;
UPDATE plot.take SET status = 'failed', cost = NULL, params = '{"duration": 10}' WHERE version = 3;
UPDATE plot.image_job SET status = 'completed', cost = 0.078;
SELECT tests.sign_in('ed');
SELECT results_eq('SELECT kind, model, resolution, runs, per_unit FROM api.model_cost ORDER BY kind, resolution',
                  $$VALUES ('image', 'google/x', NULL, 1, 0.039::numeric),
                           ('video', 'alibaba/happywan', '720p', 1, 0.11::numeric),
                           ('video', 'alibaba/happywan', NULL, 1, 0.18::numeric)$$,
                  'what was paid per second or image, by model and resolution, from finished work only');
SELECT is((SELECT estimate FROM api.image_job), 0.08::numeric, 'the job shows its estimate next to its cost');
SELECT tests.act_as('partyplot_worker');
INSERT INTO plot.element_image (workspace_id, element_id, file_key, job_id, cost)
SELECT workspace_id, element_id, 'images/' || repeat('e', 64) || '.png', id, 0.039 FROM plot.image_job;
SELECT tests.sign_in('ed');
SELECT results_eq('SELECT cost, estimate FROM api.element_image', $$VALUES (0.039::numeric, 0.04::numeric)$$,
                  'an image it made shows its share of the estimate');
SELECT results_eq('SELECT spent, spent_on_takes, spent_on_library FROM api.series',
                  $$VALUES (2.078::numeric, 2.0::numeric, 0.078::numeric)$$, 'a series counts its takes and its library images');
SELECT tests.sign_in('bea');
SELECT is_empty('SELECT 1 FROM api.model_cost', 'another workspace sees nothing of what A paid');

SELECT * FROM finish();
ROLLBACK;
