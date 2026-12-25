// Library images generated from text: claim a pending plot.image_job, call OpenRouter, save each image to the bucket
// and add it to the element. Like takes, a job is sent once; one cut off mid-request is marked failed.
import { message, one, pool } from './db.ts';
import { preferringNoTraining, generateImages, type ImageRequest } from './openrouter.ts';
import { imageDataUrl, saveBytes } from './storage.ts';

type Job = {
  id: number;
  workspace_id: number;
  element_id: number;
  look_id: number | null;
  model: string;
  prompt: string;
  aspect_ratio: string | null;
  n: number;
  use_existing: boolean;
};

const claim = () =>
  one<Job>(
    `UPDATE plot.image_job SET status = 'running'
      WHERE id = (SELECT id FROM plot.image_job WHERE status = 'pending' ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1)
     RETURNING *`,
  );

async function run(job: Job): Promise<void> {
  const req: ImageRequest = { model: job.model, prompt: job.prompt, n: job.n };
  if (job.aspect_ratio) req.aspect_ratio = job.aspect_ratio;
  if (job.use_existing) {
    const keys = (await pool.query<{ file_key: string }>(
      `SELECT unnest(plot.reference_images($1, $2)) AS file_key LIMIT 4`, [job.element_id, job.look_id],
    )).rows;
    if (keys.length) {
      req.input_references = await Promise.all(
        keys.map(async (k) => ({ type: 'image_url' as const, image_url: { url: await imageDataUrl(job.workspace_id, k.file_key) } })),
      );
    }
  }
  const { images, cost, generationId } = await preferringNoTraining('plot.image_model', job.model,
    (provider) => generateImages(job.workspace_id, { ...req, provider }));
  if (!images.length) throw new Error('The model sent back no images');
  for (const img of images) {
    const key = await saveBytes(job.workspace_id, img.bytes, img.type);
    await pool.query(
      `INSERT INTO plot.element_image (workspace_id, element_id, look_id, file_key, prompt, model, cost, job_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [job.workspace_id, job.element_id, job.look_id, key, job.prompt, job.model, cost === null ? null : cost / images.length,
       job.id],
    );
  }
  await pool.query(`UPDATE plot.image_job SET status = 'completed', cost = $2, generation_id = $3 WHERE id = $1`,
    [job.id, cost, generationId]);
  console.log(`image job ${job.id}: ${images.length} image(s) ($${cost ?? '?'})`);
}

export async function runImageJobs(): Promise<void> {
  for (let job = await claim(); job; job = await claim()) {
    try {
      await run(job);
    } catch (err) {
      await pool.query(`UPDATE plot.image_job SET status = 'failed', error = $2 WHERE id = $1`, [job.id, message(err)]);
      console.error(`image job ${job.id} failed: ${message(err)}`);
    }
  }
}

export async function recoverInterruptedImages(): Promise<void> {
  await pool.query(
    `UPDATE plot.image_job SET status = 'failed',
            error = 'The worker stopped during this job: check OpenRouter''s activity page before trying again'
      WHERE status = 'running'`,
  );
}
