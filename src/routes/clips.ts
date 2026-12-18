// Episodes → clips → takes (v1, v2, …).
import { compileTake, type ClipElement, type Pick } from '../compile.ts';
import { HttpError, many, one, pool, type Take } from '../db.ts';
import { lastFrame } from '../frames.ts';
import type { Route } from '../http.ts';
import { listVideoModels } from '../openrouter.ts';
import { kick } from '../worker.ts';

const MAX_MODELS = 3;

// Shown first in the picker: long single-pass clips with dialogue audio.
const RECOMMENDED = ['alibaba/happywan', 'meta/muse-video-2', 'bytedance/seedance-2.5', 'alibaba/happywan-prime',
  'bytedance/seedance-2.5-flash', 'minimax/hailuo-3', 'alibaba/wan-3.0', 'google/veo-3.1-lite'];

type Clip = { id: number; episode_id: number; number: number; title: string; duration: number | null; prompt: string };

async function clipElements(clipId: number): Promise<ClipElement[]> {
  return many<ClipElement>(
    `select e.kind, e.name, e.voice_url,
       coalesce((select array_agg(i.path order by i.is_primary desc, i.id) from element_images i where i.element_id = e.id), '{}') as images
     from clip_elements ce join elements e on e.id = ce.element_id where ce.clip_id = $1
     order by case e.kind when 'character' then 0 when 'location' then 1 else 2 end, e.name`,
    [clipId],
  );
}

// The previous clip's kept take (or its newest finished one), for a seamless cut.
async function previousEnding(clip: Clip): Promise<string> {
  const [take] = await many<{ video_path: string }>(
    `select t.video_path from takes t join clips c on c.id = t.clip_id
     where c.episode_id = $1 and c.number < $2 and t.status = 'completed'
     order by c.number desc, t.kept desc nulls last, t.version desc limit 1`,
    [clip.episode_id, clip.number],
  );
  if (!take) throw new HttpError(400, 'The previous clip has no finished take to continue from');
  return lastFrame(take.video_path);
}

async function createTakes(clipId: number, picks: Pick[], continueFromPrevious: boolean): Promise<Take[]> {
  if (!picks?.length || picks.length > MAX_MODELS) throw new HttpError(400, `Pick 1–${MAX_MODELS} models`);
  const clip = await one<Clip>(`select * from clips where id = $1`, [clipId]);
  const { aspect_ratio } = await one<{ aspect_ratio: string }>(
    `select s.aspect_ratio from series s join episodes e on e.series_id = s.id where e.id = $1`, [clip.episode_id]);
  const models = await listVideoModels();
  const elements = await clipElements(clip.id);
  const firstFrame = continueFromPrevious ? await previousEnding(clip) : undefined;
  const rows = picks.map((p) => {
    const m = models.find((x) => x.id === p.model);
    if (!m) throw new HttpError(400, `Unknown model ${p.model}`);
    return compileTake(m, clip, aspect_ratio, elements, p, firstFrame);
  });
  // Versions are numbered per clip in one statement, so a multi-model run gets consecutive numbers.
  const takes = await many<Take>(
    `insert into takes (clip_id, version, model, prompt, params, inputs)
     select $1, (select coalesce(max(version), 0) from takes where clip_id = $1) + n, m, p, pa, i
     from unnest($2::text[], $3::text[], $4::jsonb[], $5::jsonb[]) with ordinality as t(m, p, pa, i, n)
     returning *`,
    [clip.id, rows.map((r) => r.model), rows.map((r) => r.prompt), rows.map((r) => JSON.stringify(r.params)), rows.map((r) => JSON.stringify(r.inputs))],
  );
  kick();
  return takes;
}

export const clipRoutes: Route[] = [
  ['GET', /^\/api\/episodes\/(\d+)$/, async ({ params: [id] }) => {
    const episode = await one<{ series_id: number }>(`select * from episodes where id = $1`, [id]);
    return {
      episode,
      series: await one(`select * from series where id = $1`, [episode.series_id]),
      clips: await many(
        `select c.*,
           coalesce((select array_agg(element_id::int) from clip_elements where clip_id = c.id), '{}') as element_ids,
           coalesce((select json_agg(t order by t.version desc) from takes t where t.clip_id = c.id), '[]') as takes
         from clips c where c.episode_id = $1 order by c.number`,
        [id],
      ),
    };
  }],

  // Edit a clip: { title?, duration?, prompt?, element_ids? }
  ['POST', /^\/api\/clips\/(\d+)$/, async ({ params: [id], body }) => {
    const { title, duration, prompt, element_ids } = await body();
    const clip = await one(
      `update clips set title = coalesce($2, title), duration = coalesce($3, duration), prompt = coalesce($4, prompt), updated_at = now()
       where id = $1 returning *`,
      [id, title?.trim() || null, duration ?? null, prompt ?? null],
    );
    if (Array.isArray(element_ids)) {
      await pool.query(`delete from clip_elements where clip_id = $1`, [id]);
      await pool.query(`insert into clip_elements (clip_id, element_id) select $1, unnest($2::bigint[])`, [id, element_ids]);
    }
    return clip;
  }],

  // { picks: [{ model, resolution? }], continue_from_previous }
  ['POST', /^\/api\/clips\/(\d+)\/takes$/, async ({ params: [id], body }) => {
    const { picks, continue_from_previous } = await body();
    return createTakes(Number(id), picks, !!continue_from_previous);
  }],

  ['POST', /^\/api\/takes\/(\d+)\/kept$/, async ({ params: [id], body }) => {
    await pool.query(`update takes set kept = $2, updated_at = now() where id = $1`, [id, (await body()).kept ?? null]);
  }],

  // Same request again, as the next version.
  ['POST', /^\/api\/takes\/(\d+)\/retry$/, async ({ params: [id] }) => {
    const take = await one<Take>(
      `insert into takes (clip_id, version, model, prompt, params, inputs)
       select clip_id, (select max(version) from takes x where x.clip_id = t.clip_id) + 1, model, prompt, params, inputs
       from takes t where id = $1 returning *`,
      [id],
    );
    kick();
    return take;
  }],

  // Generation models only (upscalers/editors that need a video input are dropped), recommended first.
  ['GET', /^\/api\/video-models$/, async () => {
    const all = (await listVideoModels()).filter((m) => !m.required_input_modalities?.some((t) => t !== 'text'));
    const rank = (id: string) => (RECOMMENDED.includes(id) ? RECOMMENDED.indexOf(id) : 100);
    return all
      .sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id))
      .map((m) => ({
        id: m.id, name: m.name.replace(/^[^:]+:\s*/, ''), description: m.description, recommended: RECOMMENDED.includes(m.id),
        durations: m.supported_durations, resolutions: m.supported_resolutions, aspect_ratios: m.supported_aspect_ratios,
        first_frame: !!m.supported_frame_images?.includes('first_frame'),
        audio: !!m.generate_audio, voice_refs: !!m.input_modalities?.some((i) => i.type === 'audio'),
        image_refs: !!m.input_modalities?.some((i) => i.type === 'image'),
        pricing: m.pricing_skus,
      }));
  }],
];
