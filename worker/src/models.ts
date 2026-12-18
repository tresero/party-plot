// Copies OpenRouter's public model lists into plot.video_model and plot.image_model, which the admin reads and
// api.create_takes checks against. Only video models that can work from text are listed.
import { usable } from './compile.ts';
import { pool } from './db.ts';
import { listImageModels, listVideoModels } from './openrouter.ts';

async function replace(table: 'plot.video_model' | 'plot.image_model', models: { id: string; name: string }[]): Promise<void> {
  if (!models.length) return; // an empty answer is a glitch, not every model gone
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO ${table} (id, name, data, updated_at)
       SELECT m ->> 'id', coalesce(m ->> 'name', m ->> 'id'), m, now() FROM jsonb_array_elements($1::jsonb) m
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, data = excluded.data, updated_at = now()`,
      [JSON.stringify(models)],
    );
    await client.query(`DELETE FROM ${table} WHERE id <> ALL ($1::text[])`, [models.map((m) => m.id)]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function refreshModels(): Promise<void> {
  const [video, image] = await Promise.all([listVideoModels(), listImageModels()]);
  await replace('plot.video_model', video.filter(usable));
  await replace('plot.image_model', image);
}
