-- Typical render time (015-typical-render-time.sql): the median time per second of video, or per image job.
BEGIN;
\ir setup.psql
SELECT plan(4);

INSERT INTO plot.video_model (id, name, data) VALUES ('alibaba/happywan', 'HappyWan', '{}');
INSERT INTO plot.image_model (id, name, data) VALUES ('google/gemini-nano-banana-3', 'Nano Banana 3', '{}');

SELECT tests.sign_in('ann');
SELECT api.set_storage('http://localhost:9010', 'dev', 'k', 's', path_style => true);
SELECT api.set_openrouter_key('sk-or-v1-0123456789abcdef0123');
INSERT INTO api.series (title) VALUES ('Harbor Lights');
INSERT INTO api.element (series_id, kind, name) SELECT id, 'character', 'Oskar' FROM api.series;
INSERT INTO api.episode (series_id, number) SELECT id, 1 FROM api.series;
INSERT INTO api.clip (episode_id, number, duration, prompt) SELECT id, 1, 10, 'OSKAR waits.' FROM api.episode;
SELECT api.create_takes((SELECT id FROM api.clip),
  '[{"model": "alibaba/happywan"}, {"model": "alibaba/happywan"}, {"model": "alibaba/happywan"}]');
INSERT INTO api.image_job (element_id, model, prompt) SELECT id, 'google/gemini-nano-banana-3', 'Oskar' FROM api.element;

SELECT tests.act_as('partyplot_worker');
UPDATE plot.take SET status = 'completed', cost = 1, params = '{"duration": 10}';
UPDATE plot.image_job SET status = 'completed', cost = 0.04;
-- Times set after the status, which stamps finished_at itself: 100 s, 300 s and 2000 s for 10 s of video.
UPDATE plot.take SET created_at = '2026-12-25 10:00',
  finished_at = '2026-12-25 10:00'::timestamptz + make_interval(secs => (ARRAY[100, 300, 2000])[version]);
UPDATE plot.image_job SET created_at = '2026-12-25 10:00', finished_at = '2026-12-25 10:00:21.6';

SELECT tests.sign_in('vi');
SELECT is((SELECT typical_seconds FROM api.model_cost WHERE kind = 'video'), 30.0,
  'video: the median seconds per second of video, so one slow render doesn''t skew it');
SELECT is((SELECT typical_seconds FROM api.model_cost WHERE kind = 'image'), 21.6, 'images: the median per job');
SELECT is((SELECT per_unit FROM api.model_cost WHERE kind = 'video'), 0.1, 'what it cost per second is unchanged');

SELECT tests.sign_in('bea');
SELECT is((SELECT count(*) FROM api.model_cost), 0::bigint, 'another workspace sees none of it');

SELECT * FROM finish();
ROLLBACK;
