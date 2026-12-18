// Series, episodes and script import.
import { HttpError, many, one, pool } from '../db.ts';
import type { Route } from '../http.ts';
import { parseScript } from '../script.ts';

async function upsertElement(seriesId: number, kind: string, name: string, description: string): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    `insert into elements (series_id, kind, name, description) values ($1, $2, $3, $4)
     on conflict (series_id, kind, lower(name)) do update set name = elements.name
     returning id`,
    [seriesId, kind, name, description],
  );
  return rows[0].id;
}

// Re-importing a revised draft updates clips in place and keeps their takes and library images.
async function importScript(seriesId: number, text: string): Promise<{ episode_id: number }> {
  const parsed = parseScript(text);
  const series = await one<{ id: number }>(`select id from series where id = $1`, [seriesId]);
  const { id: episodeId } = await one<{ id: number }>(
    `insert into episodes (series_id, number, title, script) values ($1, $2, $3, $4)
     on conflict (series_id, number) do update set title = excluded.title, script = excluded.script
     returning id`,
    [series.id, parsed.number, parsed.title, text],
  );
  const characterIds = new Map<string, number>();
  for (const c of parsed.cast) characterIds.set(c.name, await upsertElement(seriesId, 'character', c.name, c.description));

  for (const clip of parsed.clips) {
    const { id: clipId } = await one<{ id: number }>(
      `insert into clips (episode_id, number, title, duration, prompt) values ($1, $2, $3, $4, $5)
       on conflict (episode_id, number) do update
         set title = excluded.title, duration = excluded.duration, prompt = excluded.prompt, updated_at = now()
       returning id`,
      [episodeId, clip.number, clip.title, clip.duration, clip.prompt],
    );
    const ids = clip.characters.map((n) => characterIds.get(n)!);
    if (clip.location) ids.push(await upsertElement(seriesId, 'location', clip.location.name, clip.location.description));
    await pool.query(
      `insert into clip_elements (clip_id, element_id) select $1, unnest($2::bigint[]) on conflict do nothing`,
      [clipId, ids],
    );
  }
  // Clips cut from the new draft go, unless they already have takes.
  await pool.query(
    `delete from clips c where episode_id = $1 and number <> all($2::int[])
     and not exists (select 1 from takes t where t.clip_id = c.id)`,
    [episodeId, parsed.clips.map((c) => c.number)],
  );
  return { episode_id: episodeId };
}

export const seriesRoutes: Route[] = [
  ['GET', /^\/api\/series$/, () =>
    many(`select s.*, (select count(*) from episodes e where e.series_id = s.id)::int as episodes from series s order by s.created_at desc`)],

  ['POST', /^\/api\/series$/, async ({ body }) => {
    const { title, aspect_ratio } = await body();
    if (!title?.trim()) throw new HttpError(400, 'Title is required');
    return one(`insert into series (title, aspect_ratio) values ($1, coalesce($2, '9:16')) returning *`, [title.trim(), aspect_ratio || null]);
  }],

  ['GET', /^\/api\/series\/(\d+)$/, async ({ params: [id] }) => ({
    series: await one(`select * from series where id = $1`, [id]),
    episodes: await many(
      `select e.id, e.number, e.title,
         (select count(*) from clips c where c.episode_id = e.id)::int as clips,
         (select count(distinct c.id) from clips c join takes t on t.clip_id = c.id where c.episode_id = e.id and t.kept)::int as clips_kept,
         (select coalesce(sum(t.cost), 0) from clips c join takes t on t.clip_id = c.id where c.episode_id = e.id) as spent
       from episodes e where e.series_id = $1 order by e.number`,
      [id],
    ),
  })],

  ['POST', /^\/api\/series\/(\d+)\/import$/, async ({ params: [id], body }) => importScript(Number(id), (await body()).script ?? '')],

  ['GET', /^\/api\/series\/(\d+)\/stats$/, ({ params: [id] }) =>
    many(
      `select t.model, count(*)::int as takes, count(*) filter (where t.kept)::int as kept,
         coalesce(sum(t.cost), 0) as spent, sum(t.cost) / nullif(count(*) filter (where t.kept), 0) as cost_per_kept
       from takes t join clips c on c.id = t.clip_id join episodes e on e.id = c.episode_id
       where e.series_id = $1 and t.status in ('completed', 'failed') group by t.model order by spent desc`,
      [id],
    )],
];
