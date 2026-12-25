// Takes: claim a pending one (FOR UPDATE SKIP LOCKED), build its request, send it, then poll until it is done and
// save the video and its last frame to the workspace's bucket.
//
// Money: a take is sent once. It moves to 'submitting' before the request and is never resent from there; one left in
// 'submitting' (the worker stopped mid-request) is marked failed with a note to check OpenRouter's activity page.
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { compileTake, type ClipElement, type Inputs } from './compile.ts';
import { many, message, one, pool } from './db.ts';
import { preferringNoTraining, download, OpenRouterError, pollVideo, submitVideo, type VideoModel, type VideoRequest } from './openrouter.ts';
import { imageDataUrl, saveFile, signUrl } from './storage.ts';

const run = promisify(execFile);

type Take = {
  id: number;
  workspace_id: number;
  clip_id: number;
  version: number;
  model: string;
  resolution: string | null;
  continue_from_previous: boolean;
  job_id: string | null;
  prompt: string | null;
  params: Record<string, unknown> | null;
  inputs: Inputs | null;
};

async function setTake(id: number, fields: Record<string, unknown>): Promise<void> {
  const keys = Object.keys(fields);
  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
  await pool.query(`UPDATE plot.take SET ${sets} WHERE id = $1`, [id, ...Object.values(fields)]);
}

async function claimPending(): Promise<Take | undefined> {
  return one<Take>(
    `UPDATE plot.take SET status = 'submitting'
      WHERE id = (SELECT id FROM plot.take WHERE status = 'pending' ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1)
     RETURNING *`,
  );
}

// The last frame of the previous clip's kept take, or of its newest finished one.
async function previousEnding(t: Take): Promise<string> {
  const r = await one<{ last_frame_key: string }>(
    `SELECT pt.last_frame_key
       FROM plot.clip c
       JOIN plot.clip prev ON prev.episode_id = c.episode_id AND prev.number = c.number - 1
       JOIN plot.take pt ON pt.clip_id = prev.id AND pt.status = 'completed' AND pt.last_frame_key IS NOT NULL
      WHERE c.id = $1
      ORDER BY pt.kept IS TRUE DESC, pt.version DESC
      LIMIT 1`,
    [t.clip_id],
  );
  if (!r) throw new Error('The previous clip has no finished take to continue from');
  return r.last_frame_key;
}

async function compile(t: Take) {
  const model = await one<{ data: VideoModel }>('SELECT data FROM plot.video_model WHERE id = $1', [t.model]);
  if (!model) throw new Error(`OpenRouter no longer lists ${t.model}`);
  const clip = (await one<{ prompt: string; duration: number | null; aspect_ratio: string }>(
    `SELECT c.prompt, c.duration, s.aspect_ratio
       FROM plot.clip c JOIN plot.episode e ON e.id = c.episode_id JOIN plot.series s ON s.id = e.series_id
      WHERE c.id = $1`,
    [t.clip_id],
  ))!;
  const elements = await many<ClipElement>(
    `SELECT el.kind, el.name, el.voice_key, plot.reference_images(el.id, ce.look_id) AS images,
            CASE WHEN lk.id IS NOT NULL THEN jsonb_build_object('name', lk.name, 'description', lk.description) END AS look
       FROM plot.clip_element ce JOIN plot.element el ON el.id = ce.element_id LEFT JOIN plot.look lk ON lk.id = ce.look_id
      WHERE ce.clip_id = $1
      ORDER BY CASE el.kind WHEN 'character' THEN 0 WHEN 'location' THEN 1 ELSE 2 END, el.name`,
    [t.clip_id],
  );
  const firstFrame = t.continue_from_previous ? await previousEnding(t) : null;
  return compileTake(model.data, clip, clip.aspect_ratio, t.resolution, elements, firstFrame);
}

// Images go as data URLs (they work with every model and need no public link); voices go as signed links, which
// OpenRouter fetches, so they need a bucket on the internet.
async function toRequest(t: Take, c: { prompt: string; params: Record<string, unknown>; inputs: Inputs }): Promise<VideoRequest> {
  const refs: NonNullable<VideoRequest['input_references']> = [
    ...(await Promise.all(
      c.inputs.images.map(async (i) => ({ type: 'image_url' as const, image_url: { url: await imageDataUrl(t.workspace_id, i.key) } })),
    )),
    ...(await Promise.all(
      c.inputs.voices.map(async (v) => ({ type: 'audio_url' as const, audio_url: { url: await signUrl(t.workspace_id, 'GET', v.key) } })),
    )),
  ];
  const req: VideoRequest = { model: t.model, prompt: c.prompt, ...c.params };
  if (refs.length) req.input_references = refs;
  if (c.inputs.first_frame) {
    req.frame_images = [
      { type: 'image_url', image_url: { url: await imageDataUrl(t.workspace_id, c.inputs.first_frame) }, frame_type: 'first_frame' },
    ];
  }
  return req;
}

export async function submitPending(): Promise<void> {
  for (let t = await claimPending(); t; t = await claimPending()) {
    let compiled;
    try {
      compiled = await compile(t);
      await setTake(t.id, { prompt: compiled.prompt, params: compiled.params, inputs: compiled.inputs });
    } catch (err) {
      // Nothing was sent: no charge.
      await setTake(t.id, { status: 'failed', error: message(err), finished_at: new Date() });
      continue;
    }
    try {
      const req = await toRequest(t, compiled);
      const job = await preferringNoTraining('plot.video_model', t.model,
        (provider) => submitVideo(t.workspace_id, { ...req, provider }));
      await setTake(t.id, { job_id: job.id, status: 'in_progress' });
      console.log(`take ${t.id} (v${t.version}) sent to ${t.model} as ${job.id}`);
    } catch (err) {
      // Too many jobs rendering at once: OpenRouter refused it, so it can safely wait for the next round.
      if (err instanceof OpenRouterError && err.status === 402 && err.body.includes('in_flight_budget_exhausted')) {
        await setTake(t.id, { status: 'pending' });
        return;
      }
      await setTake(t.id, { status: 'failed', error: message(err), finished_at: new Date() });
      console.error(`take ${t.id} not sent: ${message(err)}`);
    }
  }
}

async function lastFrame(video: string, dir: string): Promise<string> {
  const out = join(dir, 'last.png');
  await run('ffmpeg', ['-v', 'error', '-sseof', '-0.1', '-i', video, '-frames:v', '1', '-update', '1', '-y', out]);
  return out;
}

async function finish(t: Take & { job_id: string }, url: string, cost: number | null, generationId: string | null): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'partyplot-'));
  try {
    const video = join(dir, 'take.mp4');
    await download(t.workspace_id, url, video);
    const videoKey = await saveFile(t.workspace_id, video, 'video/mp4');
    let frameKey: string | null = null;
    try {
      frameKey = await saveFile(t.workspace_id, await lastFrame(video, dir), 'image/png');
    } catch (err) {
      console.error(`take ${t.id}: no last frame (${message(err)})`);
    }
    await setTake(t.id, { status: 'completed', cost, generation_id: generationId, video_key: videoKey, last_frame_key: frameKey, finished_at: new Date() });
    console.log(`take ${t.id} done → ${videoKey} ($${cost ?? '?'})`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function pollInProgress(): Promise<void> {
  for (const t of await many<Take & { job_id: string }>(`SELECT * FROM plot.take WHERE status = 'in_progress' ORDER BY id`)) {
    try {
      const job = await pollVideo(t.workspace_id, t.job_id);
      const cost = job.usage?.cost ?? null;
      const generationId = job.generation_id ?? null;
      if (job.status === 'completed') {
        await finish(t, job.unsigned_urls![0], cost, generationId);
      } else if (job.status === 'failed' || job.status === 'cancelled' || job.status === 'expired') {
        await setTake(t.id, { status: 'failed', cost, generation_id: generationId, error: `${job.status}: ${JSON.stringify(job.error ?? '')}`, finished_at: new Date() });
      }
    } catch (err) {
      // Poll, download or upload trouble: it stays in_progress and is tried again; the job id is safe in the table.
      console.error(`take ${t.id}: ${message(err)}`);
    }
  }
}

export async function recoverInterrupted(): Promise<void> {
  const { rowCount } = await pool.query(
    `UPDATE plot.take SET status = 'failed', finished_at = now(),
            error = 'The worker stopped while sending this take: check OpenRouter''s activity page before trying again'
      WHERE status = 'submitting'`,
  );
  if (rowCount) console.error(`${rowCount} take(s) were cut off mid-send and marked failed`);
}
