// Library images: claim a pending plot.image_job, send its prompt with the references someone picked (named in order,
// as takes do), save each image to the bucket and add it to the element. Like takes, a job is sent once; one cut off
// mid-request is marked failed.
import { legend, type Inputs } from './compile.ts';
import { many, message, one, pool } from './db.ts';
import { generateImages, preferringNoTraining, type ImageModel, type ImageRequest } from './openrouter.ts';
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
  reference_ids: number[];
};

const claim = () =>
  one<Job>(
    `UPDATE plot.image_job SET status = 'running'
      WHERE id = (SELECT id FROM plot.image_job WHERE status = 'pending' ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1)
     RETURNING *`,
  );

// The picked images, in order, checked against what the model takes. Nothing is sent if one is gone.
async function references(job: Job): Promise<Inputs['images']> {
  if (!job.reference_ids.length) return [];
  const refs = await many<{ key: string; label: string }>(
    `SELECT i.file_key AS key, i.name AS label
       FROM unnest($1::bigint[]) WITH ORDINALITY r(id, n) JOIN plot.element_image i ON i.id = r.id AND i.workspace_id = $2
      ORDER BY r.n`,
    [job.reference_ids, job.workspace_id],
  );
  if (refs.length < job.reference_ids.length) throw new Error('A reference image was deleted before this was sent; nothing was sent');
  const model = await one<{ data: ImageModel }>('SELECT data FROM plot.image_model WHERE id = $1', [job.model]);
  const max = model?.data.supported_parameters?.input_references?.max ?? 0;
  if (refs.length > max) {
    throw new Error(`${job.model} takes ${max ? `at most ${max} reference images` : 'no reference images'}; nothing was sent`);
  }
  return refs;
}

async function run(job: Job): Promise<void> {
  const refs = await references(job);
  const req: ImageRequest = { model: job.model, prompt: job.prompt + legend(refs), n: job.n };
  if (job.aspect_ratio) req.aspect_ratio = job.aspect_ratio;
  if (refs.length) {
    req.input_references = await Promise.all(
      refs.map(async (r) => ({ type: 'image_url' as const, image_url: { url: await imageDataUrl(job.workspace_id, r.key) } })),
    );
  }
  await pool.query('UPDATE plot.image_job SET inputs = $2 WHERE id = $1', [job.id, { images: refs }]);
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
