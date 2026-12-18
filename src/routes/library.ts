// The library: characters, locations and props, with reference images uploaded or generated from text.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { HttpError, many, one, pool } from '../db.ts';
import type { Route } from '../http.ts';
import { generateImages, listImageModels } from '../openrouter.ts';
import { MEDIA_DIR, seriesDir, slug } from '../paths.ts';

const EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' };
const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
const KINDS = ['character', 'location', 'prop'];

type Element = { id: number; series_id: number; kind: string; name: string; description: string };

async function saveImage(el: Element, bytes: Buffer, type: string, meta: { prompt?: string; model?: string; cost?: number | null }) {
  const series = await one<{ id: number; title: string }>(`select id, title from series where id = $1`, [el.series_id]);
  const path = `${seriesDir(series)}/library/${el.kind}-${slug(el.name)}-${randomBytes(4).toString('hex')}${EXT[type] ?? '.png'}`;
  await mkdir(dirname(join(MEDIA_DIR, path)), { recursive: true });
  await writeFile(join(MEDIA_DIR, path), bytes);
  // The first image an element gets becomes its primary.
  return one(
    `insert into element_images (element_id, path, prompt, model, cost, is_primary)
     values ($1, $2, $3, $4, $5, not exists (select 1 from element_images where element_id = $1)) returning *`,
    [el.id, path, meta.prompt ?? null, meta.model ?? null, meta.cost ?? null],
  );
}

export const libraryRoutes: Route[] = [
  ['GET', /^\/api\/series\/(\d+)\/elements$/, ({ params: [id] }) =>
    many(
      `select e.*, coalesce((select json_agg(i order by i.is_primary desc, i.id) from element_images i where i.element_id = e.id), '[]') as images
       from elements e where e.series_id = $1 order by e.kind, e.name`,
      [id],
    )],

  ['POST', /^\/api\/series\/(\d+)\/elements$/, async ({ params: [id], body }) => {
    const { kind, name, description } = await body();
    if (!KINDS.includes(kind)) throw new HttpError(400, `Kind must be one of ${KINDS.join(', ')}`);
    if (!name?.trim()) throw new HttpError(400, 'Name is required');
    return one(`insert into elements (series_id, kind, name, description) values ($1, $2, $3, $4) returning *`, [id, kind, name.trim(), description ?? '']);
  }],

  ['POST', /^\/api\/elements\/(\d+)$/, async ({ params: [id], body }) => {
    const { name, description, voice_url } = await body();
    if (voice_url && !/^https:\/\//.test(voice_url)) throw new HttpError(400, 'Voice sample must be a public https:// link (OpenRouter fetches it)');
    return one(
      `update elements set name = coalesce($2, name), description = coalesce($3, description), voice_url = $4 where id = $1 returning *`,
      [id, name?.trim() || null, description ?? null, voice_url || null],
    );
  }],

  ['DELETE', /^\/api\/elements\/(\d+)$/, async ({ params: [id] }) => {
    await pool.query(`delete from elements where id = $1`, [id]);
  }],

  // Upload: { dataUrl }
  ['POST', /^\/api\/elements\/(\d+)\/images$/, async ({ params: [id], body }) => {
    const m = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec((await body()).dataUrl ?? '');
    if (!m) throw new HttpError(400, 'Upload a PNG, JPEG or WebP image');
    return saveImage(await one<Element>(`select * from elements where id = $1`, [id]), Buffer.from(m[2], 'base64'), m[1], {});
  }],

  // Generate from text: { model, prompt, aspect_ratio, n, use_existing }
  // use_existing sends the element's current images along, for new angles of the same face.
  ['POST', /^\/api\/elements\/(\d+)\/generate$/, async ({ params: [id], body }) => {
    const { model, prompt, aspect_ratio, n, use_existing } = await body();
    if (!prompt?.trim()) throw new HttpError(400, 'Prompt is required');
    const el = await one<Element>(`select * from elements where id = $1`, [id]);
    const existing = use_existing
      ? await many<{ path: string }>(`select path from element_images where element_id = $1 order by is_primary desc, id limit 4`, [id])
      : [];
    const refs = await Promise.all(existing.map(async ({ path }) => ({
      type: 'image_url' as const,
      image_url: { url: `data:${MIME[extname(path)] ?? 'image/png'};base64,${(await readFile(join(MEDIA_DIR, path))).toString('base64')}` },
    })));
    const out = await generateImages({ model, prompt, aspect_ratio, n: Number(n) || 1, ...(refs.length ? { input_references: refs } : {}) });
    const each = out.cost == null ? null : out.cost / Math.max(1, out.images.length);
    return Promise.all(out.images.map((img) => saveImage(el, img.bytes, img.type, { prompt, model, cost: each })));
  }],

  ['POST', /^\/api\/element-images\/(\d+)\/primary$/, async ({ params: [id] }) => {
    await pool.query(
      `update element_images set is_primary = (id = $1) where element_id = (select element_id from element_images where id = $1)`,
      [id],
    );
  }],

  ['DELETE', /^\/api\/element-images\/(\d+)$/, async ({ params: [id] }) => {
    const img = await one<{ path: string }>(`delete from element_images where id = $1 returning path`, [id]);
    await unlink(join(MEDIA_DIR, img.path)).catch(() => {});
  }],

  ['GET', /^\/api\/image-models$/, async () =>
    (await listImageModels()).map((m) => ({
      id: m.id, name: m.name, description: m.description,
      aspect_ratios: m.supported_parameters?.aspect_ratio?.values ?? null,
      max_n: m.supported_parameters?.n?.max ?? 1,
      max_refs: m.supported_parameters?.input_references?.max ?? 0,
    }))],
];
