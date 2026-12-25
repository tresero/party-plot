-- Finish times (011-finish-times.sql): the database stamps finished_at when a take or image job ends, once.
BEGIN;
\ir setup.psql
SELECT plan(7);

INSERT INTO plot.video_model (id, name, data) VALUES ('alibaba/happywan', 'HappyWan', '{}');
INSERT INTO plot.image_model (id, name, data) VALUES ('google/gemini-nano-banana-3', 'Nano Banana 3', '{}');

SELECT tests.sign_in('ann');
SELECT api.set_storage('http://localhost:9010', 'dev', 'k', 's', path_style => true);
SELECT api.set_openrouter_key('sk-or-v1-0123456789abcdef0123');
INSERT INTO api.series (title) VALUES ('Timing');
INSERT INTO api.element (series_id, kind, name) SELECT id, 'character', 'Marta' FROM api.series;
INSERT INTO api.episode (series_id, number) SELECT id, 1 FROM api.series;
INSERT INTO api.clip (episode_id, number, duration, prompt) SELECT id, 1, 10, 'Marta waits.' FROM api.episode;
SELECT api.create_takes((SELECT id FROM api.clip), '[{"model": "alibaba/happywan"}]');
INSERT INTO api.image_job (element_id, model, prompt) SELECT id, 'google/gemini-nano-banana-3', 'Marta' FROM api.element;
INSERT INTO tests.fx SELECT 'take', id::text FROM api.take;
INSERT INTO tests.fx SELECT 'job', id::text FROM api.image_job;

SELECT tests.act_as('partyplot_worker');
UPDATE plot.image_job SET status = 'running' WHERE id = tests.id('job')::bigint;
SELECT is((SELECT finished_at FROM plot.image_job WHERE id = tests.id('job')::bigint), NULL, 'a running job has not finished');
UPDATE plot.image_job SET status = 'completed' WHERE id = tests.id('job')::bigint;
SELECT isnt((SELECT finished_at FROM plot.image_job WHERE id = tests.id('job')::bigint), NULL, 'a completed job is stamped');

-- A later change (its cost, filled in afterwards) keeps the time it finished.
UPDATE plot.image_job SET finished_at = '2026-01-01' WHERE id = tests.id('job')::bigint;
UPDATE plot.image_job SET cost = 0.04, status = 'completed' WHERE id = tests.id('job')::bigint;
SELECT is((SELECT finished_at FROM plot.image_job WHERE id = tests.id('job')::bigint), '2026-01-01'::timestamptz,
          'and keeps that time when it is changed later');

UPDATE plot.take SET status = 'submitting' WHERE id = tests.id('take')::bigint;
UPDATE plot.take SET status = 'in_progress' WHERE id = tests.id('take')::bigint;
SELECT is((SELECT finished_at FROM plot.take WHERE id = tests.id('take')::bigint), NULL, 'a take in progress has not finished');
UPDATE plot.take SET status = 'failed', error = 'no' WHERE id = tests.id('take')::bigint;
SELECT isnt((SELECT finished_at FROM plot.take WHERE id = tests.id('take')::bigint), NULL, 'a failed take is stamped');

SELECT tests.sign_in('ann');
SELECT is((SELECT finished_at FROM api.image_job WHERE id = tests.id('job')::bigint), '2026-01-01'::timestamptz,
          'the workspace sees when the job finished');
SELECT tests.sign_in('bea');
SELECT is((SELECT count(*) FROM api.image_job), 0::bigint, 'another workspace sees none of it');

SELECT * FROM finish();
ROLLBACK;
