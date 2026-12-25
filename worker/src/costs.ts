// Costs OpenRouter's answer left out: looked up afterwards in its record of the generation (generation_id), for up to
// a week after it finished. A library image gets its share of its job's.
import { many, message, pool } from './db.ts';
import { generationCost } from './openrouter.ts';

type Missing = { kind: 'take' | 'image_job'; id: number; workspace_id: number; generation_id: string };

export async function fillMissingCosts(): Promise<void> {
  const missing = await many<Missing>(
    `SELECT 'take' AS kind, id, workspace_id, generation_id FROM plot.take
      WHERE cost IS NULL AND generation_id IS NOT NULL AND status IN ('completed', 'failed')
        AND finished_at > now() - interval '7 days'
     UNION ALL
     SELECT 'image_job', id, workspace_id, generation_id FROM plot.image_job
      WHERE cost IS NULL AND generation_id IS NOT NULL AND status IN ('completed', 'failed')
        AND finished_at > now() - interval '7 days'
     LIMIT 50`,
  );
  for (const m of missing) {
    try {
      const cost = await generationCost(m.workspace_id, m.generation_id);
      if (cost === null) continue; // not recorded yet: next round
      if (m.kind === 'take') {
        await pool.query('UPDATE plot.take SET cost = $2 WHERE id = $1', [m.id, cost]);
      } else {
        await pool.query('UPDATE plot.image_job SET cost = $2 WHERE id = $1', [m.id, cost]);
        await pool.query(
          `UPDATE plot.element_image SET cost = $2::numeric / (SELECT count(*) FROM plot.element_image WHERE job_id = $1)
            WHERE job_id = $1`, [m.id, cost]);
      }
    } catch (err) {
      console.error(`${m.kind} ${m.id}: cost not found (${message(err)})`);
    }
  }
}
