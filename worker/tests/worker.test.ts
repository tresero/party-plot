// The worker end to end against the local dev stack (dev/docker-compose.yml: Postgres and the S3 store) and a fake
// OpenRouter on this machine. Nothing is sent to OpenRouter and nothing costs money. Works in its own throwaway
// workspace in the dev database and removes it afterwards. Skipped when the dev stack isn't running.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import pg from 'pg';

const ADMIN = process.env.PARTYPLOT_ADMIN_DB ?? 'postgres://postgres:postgres@127.0.0.1:5434/partyplot';
const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url));

// A one-second test video and a small PNG, made with ffmpeg.
const dir = mkdtempSync(join(tmpdir(), 'partyplot-test-'));
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=180x320:rate=10:duration=1', '-pix_fmt', 'yuv420p', join(dir, 'v.mp4')]);
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:size=64x64', '-frames:v', '1', join(dir, 'p.png')]);
const VIDEO = readFileSync(join(dir, 'v.mp4'));
const PNG = readFileSync(join(dir, 'p.png'));

// Fake OpenRouter ---------------------------------------------------------------------------------
const sent: { path: string; body: any }[] = [];
let jobs = 0;
let images = 0;
// Models whose every host may train: OpenRouter refuses a request for one that denies that, before anything is made.
const trainsOnly = new Set<string>();
const refused = { error: { code: 404, message: 'No endpoints found matching your data policy',
  metadata: { failed_routing_step: 'Filter by Data Policy' } } };
const body = async (req: IncomingMessage) => {
  let s = '';
  for await (const c of req) s += c;
  return s ? JSON.parse(s) : null;
};
const fake = createServer(async (req, res) => {
  const json = (v: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(v));
  if (req.url === '/api/v1/videos/models') return res.end(fixture('video-models.json'));
  if (req.url === '/api/v1/images/models') return res.end(fixture('image-models.json'));
  if (req.url === '/api/v1/images/models/google/gemini-nano-banana-3/endpoints') {
    return json({ endpoints: [{ pricing: [{ billable: 'output_image', unit: 'token', cost_usd: 0.00003 },
      { billable: 'input_image', unit: 'token', cost_usd: 3e-7 }] }] });
  }
  if (req.headers.authorization !== `Bearer ${KEY}`) return res.writeHead(401).end("not this workspace's key");
  if (req.method === 'POST' && req.url === '/api/v1/videos') {
    const b = await body(req);
    sent.push({ path: req.url, body: b });
    if (trainsOnly.has(b.model) && b.provider?.data_collection === 'deny') return res.writeHead(404).end(JSON.stringify(refused));
    return json({ id: `job-${++jobs}`, status: 'pending' });
  }
  const poll = req.url?.match(/^\/api\/v1\/videos\/(job-\d+)$/);
  if (poll) {
    return json({ id: poll[1], status: 'completed', unsigned_urls: [`${origin}/content/${poll[1]}`], generation_id: `gen-vid-${poll[1]}`,
      usage: { cost: 1.25 } });
  }
  if (req.url === '/api/v1/generation?id=gen-img-2') return json({ data: { total_cost: 0.05 } });
  if (req.url?.startsWith('/api/v1/generation?id=')) return res.writeHead(404).end('{"error":{"message":"Not found"}}');
  if (req.url?.startsWith('/content/')) return res.writeHead(200, { 'Content-Type': 'video/mp4' }).end(VIDEO);
  if (req.method === 'POST' && req.url === '/api/v1/images') {
    const b = await body(req);
    sent.push({ path: req.url, body: b });
    // Some answers carry no cost: it is in OpenRouter's record of the generation (/api/v1/generation).
    const usage = /no cost/.test(b.prompt) ? undefined : { cost: 0.04 };
    res.writeHead(200, { 'Content-Type': 'application/json', 'X-Generation-Id': `gen-img-${++images}` });
    return res.end(JSON.stringify({ data: [{ b64_json: PNG.toString('base64'), media_type: 'image/png' }], usage }));
  }
  res.writeHead(404).end();
});
let origin = '';
const KEY = 'sk-or-v1-worker-test-0123456789';

const admin = new pg.Client({ connectionString: ADMIN });
let up = true;
let ws = 0;
let person = '';
let w: {
  submitPending: () => Promise<void>;
  pollInProgress: () => Promise<void>;
  recoverInterrupted: () => Promise<void>;
  runImageJobs: () => Promise<void>;
  refreshModels: () => Promise<void>;
  saveBytes: (ws: number, b: Buffer, t: string) => Promise<string>;
  signUrl: (ws: number, m: 'GET' | 'PUT', k: string) => Promise<string>;
  removeUnusedFiles: () => Promise<void>;
  fillMissingCosts: () => Promise<void>;
  pool: pg.Pool;
};
const q = async <T extends pg.QueryResultRow = any>(sql: string, p: unknown[] = []) => (await admin.query<T>(sql, p)).rows;

before(async () => {
  try {
    await admin.connect();
  } catch {
    up = false;
    return;
  }
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  process.env.OPENROUTER_API_ORIGIN = origin;
  const takes = await import('../src/takes.ts');
  const images = await import('../src/images.ts');
  const models = await import('../src/models.ts');
  const storage = await import('../src/storage.ts');
  const costs = await import('../src/costs.ts');
  const db = await import('../src/db.ts');
  w = { ...takes, ...images, ...models, ...storage, ...costs, pool: db.pool };

  // Someone who may generate, in a workspace of their own with a bucket and an OpenRouter key; this connection acts
  // as them, the way PostgREST does, so the database's checks on queuing work apply.
  [{ id: person }] = await q(`SELECT auth_private.account('worker-test-' || gen_random_uuid() || '@example.com', 'Test') AS id`);
  [{ id: ws }] = await q(`SELECT plot.add_workspace('worker test', $1) AS id`, [person]);
  await q(`INSERT INTO plot.storage (workspace_id, endpoint, bucket, path_style, access_key_id, secret_access_key, prefix)
           VALUES ($1, 'http://localhost:9010', 'partyplot', true, 'devkey', 'devsecret123', 'worker-test/')`, [ws]);
  await q(`INSERT INTO plot.openrouter_key (workspace_id, api_key) VALUES ($1, $2)`, [ws, KEY]);
  await q(`SELECT set_config('request.jwt.claims', $1, false)`,
    [JSON.stringify({ iss: 'partyplot', sub: person, role: 'partyplot_member', workspace_id: ws })]);
});

after(async () => {
  if (!up) return;
  if (ws) await q(`DELETE FROM plot.workspace WHERE id = $1`, [ws]);
  if (person) await q(`DELETE FROM auth_private.users WHERE id = $1`, [person]);
  await admin.end();
  await w?.pool.end();
  fake.close();
});

test('the worker takes queued work to OpenRouter and keeps the results in the bucket', async (t) => {
  if (!up) return t.skip('dev stack not running (docker compose -f dev/docker-compose.yml up -d; dev/reset.sh)');

  await w.refreshModels();
  assert.deepEqual((await q(`SELECT id FROM plot.video_model ORDER BY id`)).map((r) => r.id),
    ['alibaba/happywan', 'google/veo-3.1-lite', 'meta/muse-video-2']);
  const [banana] = await q(`SELECT data FROM plot.image_model WHERE id = 'google/gemini-nano-banana-3'`);
  assert.deepEqual(banana.data.prices, [{ billable: 'output_image', unit: 'token', cost_usd: 0.00003 }], 'image prices, output only');

  // A series with two clips and Marta, who has a reference image and a voice.
  const [{ id: series }] = await q(`INSERT INTO plot.series (workspace_id, title) VALUES ($1, 'Test') RETURNING id`, [ws]);
  const [{ id: ep }] = await q(`INSERT INTO plot.episode (workspace_id, series_id, number) VALUES ($1, $2, 3) RETURNING id`, [ws, series]);
  const [c1, c2] = await q(`INSERT INTO plot.clip (workspace_id, episode_id, number, duration, prompt)
                            VALUES ($1, $2, 1, 25, 'Marta slides the envelope.'), ($1, $2, 2, 20, 'Brady refuses.') RETURNING id`, [ws, ep]);
  const imageKey = await w.saveBytes(ws, PNG, 'image/png');
  const voiceKey = await w.saveBytes(ws, Buffer.from('ID3 fake mp3'), 'audio/mpeg');
  assert.match(imageKey, /^worker-test\/images\/[0-9a-f]{64}\.png$/);
  const [{ id: marta }] = await q(`INSERT INTO plot.element (workspace_id, series_id, kind, name, voice_key)
                                   VALUES ($1, $2, 'character', 'Marta', $3) RETURNING id`, [ws, series, voiceKey]);
  await q(`INSERT INTO plot.element_image (workspace_id, element_id, file_key) VALUES ($1, $2, $3)`, [ws, marta, imageKey]);
  await q(`INSERT INTO plot.clip_element (workspace_id, clip_id, element_id) VALUES ($1, $2, $3), ($1, $4, $3)`, [ws, c1.id, marta, c2.id]);

  // v1 on HappyWan.
  const [v1] = await q(`INSERT INTO plot.take (workspace_id, clip_id, version, model, resolution)
                        VALUES ($1, $2, 1, 'alibaba/happywan', '720p') RETURNING id`, [ws, c1.id]);
  await w.submitPending();
  const req = sent.at(-1)!.body;
  assert.equal(req.model, 'alibaba/happywan');
  assert.equal(req.duration, 25);
  assert.equal(req.generate_audio, true);
  assert.match(req.input_references[0].image_url.url, /^http:\/\/localhost:9010\/partyplot\/worker-test\/images\/.*X-Amz-Signature=/);
  assert.match(req.input_references[1].audio_url.url, /^http:\/\/localhost:9010\/partyplot\/worker-test\/audio\/.*X-Amz-Signature=/);
  assert.match(req.prompt, /References — image 1: Marta \(character\); audio 1: Marta's voice\.$/);
  assert.deepEqual(req.provider, { data_collection: 'deny' }, 'hosts that train are refused');
  let [take] = await q(`SELECT * FROM plot.take WHERE id = $1`, [v1.id]);
  assert.equal(take.status, 'in_progress');
  assert.equal((await q(`SELECT trains FROM plot.video_model WHERE id = 'alibaba/happywan'`))[0].trains, false,
    'a host that doesn\'t train took it');
  assert.equal(take.job_id, `job-${jobs}`);
  assert.deepEqual(take.inputs.images, [{ key: imageKey, label: 'Marta (character)' }]);

  await w.pollInProgress();
  [take] = await q(`SELECT * FROM plot.take WHERE id = $1`, [v1.id]);
  assert.equal(take.status, 'completed');
  assert.equal(Number(take.cost), 1.25);
  assert.equal(take.generation_id, `gen-vid-${take.job_id}`);
  assert.match(take.video_key, /^worker-test\/videos\/[0-9a-f]{64}\.mp4$/);
  assert.match(take.last_frame_key, /^worker-test\/images\/[0-9a-f]{64}\.png$/);
  const saved = Buffer.from(await (await fetch(await w.signUrl(ws, 'GET', take.video_key))).arrayBuffer());
  assert.ok(saved.equals(VIDEO), 'the video in the bucket is the one OpenRouter made');

  // Clip 2 continues from clip 1's last frame; Muse never gets the audio flag.
  await q(`INSERT INTO plot.take (workspace_id, clip_id, version, model, continue_from_previous)
           VALUES ($1, $2, 1, 'alibaba/happywan', true), ($1, $2, 2, 'meta/muse-video-2', false)`, [ws, c2.id]);
  await w.submitPending();
  const [happy, muse] = sent.slice(-2).map((s) => s.body);
  assert.equal(happy.frame_images[0].frame_type, 'first_frame');
  assert.match(happy.frame_images[0].image_url.url, /^http:\/\/localhost:9010\/partyplot\/worker-test\/images\/.*X-Amz-Signature=/);
  assert.equal(muse.model, 'meta/muse-video-2');
  assert.equal('generate_audio' in muse, false);

  // A take the model can't make fails before anything is sent.
  const before = sent.length;
  await q(`INSERT INTO plot.take (workspace_id, clip_id, version, model, resolution) VALUES ($1, $2, 3, 'meta/muse-video-2', '4K')`, [ws, c2.id]);
  await w.submitPending();
  assert.equal(sent.length, before, 'nothing was sent');
  assert.match((await q(`SELECT error FROM plot.take WHERE clip_id = $1 AND version = 3`, [c2.id]))[0].error, /can't make 4K/);

  // A take cut off mid-send is never resent.
  await q(`INSERT INTO plot.take (workspace_id, clip_id, version, model, status) VALUES ($1, $2, 4, 'alibaba/happywan', 'submitting')`, [ws, c2.id]);
  await w.recoverInterrupted();
  await w.submitPending();
  assert.equal(sent.length, before, 'still nothing was sent');
  assert.equal((await q(`SELECT status FROM plot.take WHERE clip_id = $1 AND version = 4`, [c2.id]))[0].status, 'failed');

  // Library images from text.
  // Library images from the references someone picked, named in the prompt.
  await q(`UPDATE plot.element_image SET name = 'Marta front' WHERE file_key = $1`, [imageKey]);
  const [front] = await q(`SELECT id FROM plot.element_image WHERE file_key = $1`, [imageKey]);
  await q(`INSERT INTO plot.image_job (workspace_id, element_id, model, prompt, reference_ids, estimate)
           VALUES ($1, $2, 'google/gemini-nano-banana-3', 'Marta, three-quarter view', $3, 0.039)`, [ws, marta, [front.id]]);
  await w.runImageJobs();
  const imageReq = sent.at(-1)!.body;
  assert.match(imageReq.input_references[0].image_url.url, /^http:\/\/localhost:9010\/partyplot\/worker-test\/images\/.*X-Amz-Signature=/);
  assert.equal(imageReq.prompt, 'Marta, three-quarter view\n\nReferences — image 1: Marta front.');
  assert.deepEqual(imageReq.provider, { data_collection: 'deny' });
  assert.deepEqual((await q(`SELECT inputs FROM plot.image_job WHERE element_id = $1`, [marta]))[0].inputs,
    { images: [{ key: imageKey, label: 'Marta front' }] }, 'the job records what it sent');
  const imgs = await q(`SELECT model, cost, estimate, is_primary FROM api.element_image WHERE element_id = $1 ORDER BY id`, [marta]);
  assert.equal(imgs.length, 2);
  assert.deepEqual([imgs[1].model, Number(imgs[1].cost), Number(imgs[1].estimate), imgs[1].is_primary],
    ['google/gemini-nano-banana-3', 0.04, 0.039, false], 'the image keeps what it cost next to its estimate');
  assert.equal((await q(`SELECT generation_id FROM plot.image_job WHERE element_id = $1`, [marta]))[0].generation_id, 'gen-img-1');

  // More references than the model takes: nothing is sent.
  const before2 = sent.length;
  const extra = await w.saveBytes(ws, Buffer.concat([PNG, Buffer.from('extra')]), 'image/png');
  await q(`INSERT INTO plot.element_image (workspace_id, element_id, file_key) VALUES ($1, $2, $3)`, [ws, marta, extra]);
  const ids = (await q(`SELECT id FROM plot.element_image WHERE element_id = $1 ORDER BY id`, [marta])).map((r) => r.id);
  await q(`UPDATE plot.image_model SET data = jsonb_set(data, '{supported_parameters,input_references,max}', '1')
            WHERE id = 'google/gemini-nano-banana-3'`);
  const [tooMany] = await q(`INSERT INTO plot.image_job (workspace_id, element_id, model, prompt, reference_ids)
                             VALUES ($1, $2, 'google/gemini-nano-banana-3', 'two refs', $3) RETURNING id`, [ws, marta, ids.slice(0, 2)]);
  await w.runImageJobs();
  assert.equal(sent.length, before2, 'nothing was sent');
  assert.match((await q(`SELECT error FROM plot.image_job WHERE id = $1`, [tooMany.id]))[0].error, /at most 1 reference images/);

  // An answer without a cost: the worker looks it up in OpenRouter's record of the generation.
  const [late] = await q(`INSERT INTO plot.image_job (workspace_id, element_id, model, prompt)
                          VALUES ($1, $2, 'google/gemini-nano-banana-3', 'Marta, no cost given') RETURNING id`, [ws, marta]);
  await w.runImageJobs();
  assert.equal((await q(`SELECT cost FROM plot.image_job WHERE id = $1`, [late.id]))[0].cost, null);
  await w.fillMissingCosts();
  assert.equal(Number((await q(`SELECT cost FROM plot.image_job WHERE id = $1`, [late.id]))[0].cost), 0.05);
  assert.equal(Number((await q(`SELECT cost FROM plot.element_image WHERE job_id = $1`, [late.id]))[0].cost), 0.05, 'and its image');
  assert.equal((await q(`SELECT status FROM plot.image_job WHERE element_id = $1`, [marta]))[0].status, 'completed');

  // A model whose every host trains is marked as training and made anyway.
  trainsOnly.add('veo-test');
  await q(`UPDATE plot.video_model SET id = 'veo-test' WHERE id = 'google/veo-3.1-lite'`);
  const [veo] = await q(`INSERT INTO plot.take (workspace_id, clip_id, version, model) VALUES ($1, $2, 5, 'veo-test') RETURNING id`, [ws, c2.id]);
  await w.submitPending();
  assert.deepEqual(sent.slice(-2).map((x) => x.body.provider.data_collection), ['deny', 'allow'], 'asked without training first');
  assert.equal((await q(`SELECT status FROM plot.take WHERE id = $1`, [veo.id]))[0].status, 'in_progress');
  assert.equal((await q(`SELECT trains FROM plot.video_model WHERE id = 'veo-test'`))[0].trains, true, 'it is marked as training');
  await q(`UPDATE plot.take SET status = 'failed' WHERE id = $1`, [veo.id]);

  // Looks: in clip 1 Marta is at the gala, so the gala image goes first with the general ones, never the casual one.
  const [gala, casual] = await q(`INSERT INTO plot.look (workspace_id, element_id, name, description)
                                  VALUES ($1, $2, 'Gala', 'red gown'), ($1, $2, 'Casual', '') RETURNING id`, [ws, marta]);
  const galaKey = await w.saveBytes(ws, Buffer.concat([PNG, Buffer.from('gala')]), 'image/png');
  const casualKey = await w.saveBytes(ws, Buffer.concat([PNG, Buffer.from('casual')]), 'image/png');
  await q(`INSERT INTO plot.element_image (workspace_id, element_id, look_id, file_key) VALUES ($1, $2, $3, $4), ($1, $2, $5, $6)`,
    [ws, marta, gala.id, galaKey, casual.id, casualKey]);
  await q(`UPDATE plot.clip_element SET look_id = $3 WHERE clip_id = $1 AND element_id = $2`, [c1.id, marta, gala.id]);
  const [v2] = await q(`INSERT INTO plot.take (workspace_id, clip_id, version, model) VALUES ($1, $2, 2, 'alibaba/happywan') RETURNING id`, [ws, c1.id]);
  await w.submitPending();
  const [{ inputs }] = await q(`SELECT inputs FROM plot.take WHERE id = $1`, [v2.id]);
  const keys = inputs.images.map((i: { key: string }) => i.key);
  assert.equal(keys[0], galaKey);
  assert.ok(keys.includes(imageKey) && !keys.includes(casualKey), 'the general image goes too, the casual one never');
  assert.equal(inputs.images[0].label, 'Marta (character; look: Gala, red gown)');

  // Deleting the series lets its files go, and the worker removes them from the bucket.
  const kept = await w.saveBytes(ws, Buffer.from('still used elsewhere'), 'audio/mpeg');
  await q(`UPDATE plot.element SET voice_key = $2 WHERE id = $1`, [marta, kept]);
  const [other] = await q(`INSERT INTO plot.series (workspace_id, title) VALUES ($1, 'Other') RETURNING id`, [ws]);
  await q(`INSERT INTO plot.element (workspace_id, series_id, kind, name, voice_key) VALUES ($1, $2, 'character', 'Marta', $3)`,
    [ws, other.id, kept]);
  const status = async (key: string) => (await fetch(await w.signUrl(ws, 'GET', key))).status;
  assert.equal(await status(take.video_key), 200);
  await q(`DELETE FROM plot.series WHERE id = $1`, [series]);
  await w.removeUnusedFiles();
  for (const key of [take.video_key, take.last_frame_key, imageKey, voiceKey]) assert.equal(await status(key), 404, `${key} is gone`);
  assert.equal(await status(kept), 200, 'a file another series still uses stays');
  assert.deepEqual(await q(`SELECT key FROM plot.file_check WHERE workspace_id = $1 AND due_at <= now()`, [ws]), []);
});
