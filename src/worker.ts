// The takes table is the queue. Claim with FOR UPDATE SKIP LOCKED, submit, then poll.
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { many, pool, type Take } from './db.ts';
import { download, OpenRouterError, pollVideo, submitVideo, type VideoRequest } from './openrouter.ts';
import { MEDIA_DIR, pad, seriesDir, slug } from './paths.ts';

const TICK_MS = 15_000;
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

async function setTake(id: number, fields: Partial<Take>): Promise<void> {
  const keys = Object.keys(fields);
  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
  await pool.query(`update takes set ${sets}, updated_at = now() where id = $1`, [id, ...Object.values(fields)]);
}

async function claimPending(): Promise<Take | null> {
  const { rows } = await pool.query<Take>(
    `update takes set status = 'submitting', updated_at = now()
     where id = (select id from takes where status = 'pending' order by id for update skip locked limit 1)
     returning *`,
  );
  return rows[0] ?? null;
}

async function dataUrl(path: string): Promise<string> {
  const bytes = await readFile(join(MEDIA_DIR, path));
  return `data:${MIME[extname(path).toLowerCase()] ?? 'image/png'};base64,${bytes.toString('base64')}`;
}

async function toRequest(t: Take): Promise<VideoRequest> {
  const refs: NonNullable<VideoRequest['input_references']> = [
    ...(await Promise.all(t.inputs.images.map(async (i) => ({ type: 'image_url' as const, image_url: { url: await dataUrl(i.path) } })))),
    ...t.inputs.voices.map((v) => ({ type: 'audio_url' as const, audio_url: { url: v.url } })),
  ];
  return {
    model: t.model,
    prompt: t.prompt,
    ...t.params,
    ...(refs.length ? { input_references: refs } : {}),
    ...(t.inputs.first_frame
      ? { frame_images: [{ type: 'image_url' as const, image_url: { url: await dataUrl(t.inputs.first_frame) }, frame_type: 'first_frame' as const }] }
      : {}),
  };
}

async function submitPending(): Promise<void> {
  for (let t = await claimPending(); t; t = await claimPending()) {
    try {
      const job = await submitVideo(await toRequest(t));
      await setTake(t.id, { job_id: job.id, status: 'in_progress' });
      console.log(`take ${t.id} (v${t.version}) submitted to ${t.model} as ${job.id}`);
    } catch (err) {
      // Too many jobs rendering at once: put it back and try next tick.
      if (err instanceof OpenRouterError && err.status === 402 && err.body.includes('in_flight_budget_exhausted')) {
        await setTake(t.id, { status: 'pending' });
        return;
      }
      await setTake(t.id, { status: 'failed', error: err instanceof Error ? err.message : String(err) });
      console.error(`take ${t.id} submit failed:`, err instanceof Error ? err.message : err);
    }
  }
}

// e.g. the-velvet-debt-1/E03/E03-C02-v4-alibaba-happywan.mp4 — sorts and reads well in a Resolve bin.
async function clipFileName(t: Take): Promise<string> {
  const [r] = await many<{ id: number; title: string; ep: number; clip: number }>(
    `select s.id, s.title, e.number as ep, c.number as clip
     from clips c join episodes e on e.id = c.episode_id join series s on s.id = e.series_id where c.id = $1`,
    [t.clip_id],
  );
  const ep = `E${pad(r.ep)}`;
  return `${seriesDir(r)}/${ep}/${ep}-C${pad(r.clip)}-v${t.version}-${slug(t.model)}.mp4`;
}

async function pollInProgress(): Promise<void> {
  for (const t of await many<Take>(`select * from takes where status = 'in_progress' order by id`)) {
    try {
      const job = await pollVideo(t.job_id!);
      const cost = job.usage?.cost ?? null;
      if (job.status === 'completed') {
        const file = await clipFileName(t);
        await mkdir(dirname(join(MEDIA_DIR, file)), { recursive: true });
        await download(job.unsigned_urls![0], join(MEDIA_DIR, file));
        await setTake(t.id, { status: 'completed', video_path: file, cost });
        console.log(`take ${t.id} completed → ${file} ($${cost ?? '?'})`);
      } else if (job.status === 'failed' || job.status === 'cancelled' || job.status === 'expired') {
        await setTake(t.id, { status: 'failed', cost, error: `${job.status}: ${JSON.stringify(job.error ?? '')}` });
      }
    } catch (err) {
      // Transient poll/download errors: leave in_progress; the job_id is safe in the table.
      console.error(`take ${t.id} poll error:`, err instanceof Error ? err.message : err);
    }
  }
}

// A take left in 'submitting' means we crashed mid-request: it may or may not have been charged.
async function recoverInterrupted(): Promise<void> {
  await pool.query(
    `update takes set status = 'failed', updated_at = now(),
       error = 'Interrupted during submit; check OpenRouter activity before retrying'
     where status = 'submitting'`,
  );
}

export async function startWorker(): Promise<void> {
  await recoverInterrupted();
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await submitPending();
      await pollInProgress();
    } catch (err) {
      console.error('worker tick failed:', err);
    } finally {
      busy = false;
    }
  };
  void tick();
  setInterval(tick, TICK_MS);
}

// Lets the API kick the worker right after new takes instead of waiting a tick.
export const kick = (): void => void submitPending().catch((err) => console.error('kick failed:', err));
