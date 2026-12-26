-- Render seconds (012-render-seconds.sql): how long a take or a library image's job took, once it has ended.
BEGIN;
\ir setup.psql
SELECT plan(5);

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

SELECT is((SELECT render_seconds FROM api.take), NULL, 'a take still being made has no time yet');

SELECT tests.act_as('partyplot_worker');
UPDATE plot.take SET status = 'completed';
UPDATE plot.image_job SET status = 'completed';
-- Times set after the status, which stamps finished_at itself.
UPDATE plot.take SET created_at = '2026-12-25 10:00', finished_at = '2026-12-25 10:02:14.4';
UPDATE plot.image_job SET created_at = '2026-12-25 10:00', finished_at = '2026-12-25 10:00:21.6';
INSERT INTO plot.element_image (workspace_id, element_id, file_key, job_id)
SELECT workspace_id, element_id, 'images/' || repeat('e', 64) || '.png', id FROM plot.image_job
UNION ALL
SELECT workspace_id, element_id, 'images/' || repeat('f', 64) || '.png', NULL FROM plot.image_job;

SELECT tests.sign_in('vi');
SELECT is((SELECT render_seconds FROM api.take), 134, 'a finished take shows how long it took, in whole seconds');
SELECT is((SELECT render_seconds FROM api.element_image WHERE job_id IS NOT NULL), 22, 'an image shows how long its job took');
SELECT is((SELECT render_seconds FROM api.element_image WHERE job_id IS NULL), NULL, 'an uploaded image has no time');

SELECT tests.sign_in('bea');
SELECT is((SELECT count(*) FROM api.take), 0::bigint, 'another workspace sees none of it');

SELECT * FROM finish();
ROLLBACK;
