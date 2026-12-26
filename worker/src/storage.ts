// Files in a workspace's bucket. Links are signed by the database (plot.sign_url), which alone holds the secret key;
// files are named by their SHA-256 (plot.file_key), so saving the same bytes twice stores them once. Files nothing
// refers to any more are removed (plot.file_check).
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { message, one, pool } from './db.ts';
import type { AudioRef, ImageRef } from './openrouter.ts';

type Method = 'GET' | 'PUT' | 'DELETE';

async function signed(ws: number, method: Method, key: string, downloadName?: string): Promise<string | null> {
  return (await one<{ url: string | null }>('SELECT plot.sign_url($1, $2, $3, $4) AS url', [ws, method, key, downloadName ?? null]))!.url;
}

export async function signUrl(ws: number, method: Method, key: string, downloadName?: string): Promise<string> {
  const url = await signed(ws, method, key, downloadName);
  if (!url) throw new Error(`Workspace ${ws} has no storage set up`);
  return url;
}

// A file from the bucket for OpenRouter, as a signed link it fetches: never the bytes themselves, since OpenRouter
// refuses a request over 32 MB, which a few photos pass. So the bucket has to be on the internet.
export async function imageRef(ws: number, key: string): Promise<ImageRef> {
  return { type: 'image_url', image_url: { url: await signUrl(ws, 'GET', key) } };
}

export async function audioRef(ws: number, key: string): Promise<AudioRef> {
  return { type: 'audio_url', audio_url: { url: await signUrl(ws, 'GET', key) } };
}

async function keyFor(ws: number, sha256: string, contentType: string): Promise<string> {
  return (await one<{ key: string }>('SELECT plot.file_key($1, $2, $3) AS key', [ws, sha256, contentType]))!.key;
}

async function put(ws: number, key: string, body: BodyInit, size: number, contentType: string): Promise<void> {
  const res = await fetch(await signUrl(ws, 'PUT', key), {
    method: 'PUT',
    body,
    headers: { 'Content-Type': contentType, 'Content-Length': String(size) },
    duplex: 'half',
  } as RequestInit);
  if (!res.ok) throw new Error(`Saving ${key} to the bucket failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
}

export async function saveBytes(ws: number, bytes: Buffer, contentType: string): Promise<string> {
  const key = await keyFor(ws, createHash('sha256').update(bytes).digest('hex'), contentType);
  await put(ws, key, new Uint8Array(bytes), bytes.length, contentType);
  return key;
}

export async function saveFile(ws: number, path: string, contentType: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  const key = await keyFor(ws, hash.digest('hex'), contentType);
  const { size } = await stat(path);
  await put(ws, key, Readable.toWeb(createReadStream(path)) as unknown as BodyInit, size, contentType);
  return key;
}

// Removes the files that are due and that nothing refers to. The rows stay locked until each is done, so an upload of
// the same bytes meanwhile waits and is queued again (plot.check_file). A refusal is kept for Settings to show and
// tried again in an hour; a workspace with no bucket any more just forgets its files.
export async function removeUnusedFiles(): Promise<void> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const due = await db.query<{ workspace_id: number; key: string }>(
      `SELECT workspace_id, key FROM plot.file_check WHERE due_at <= now() ORDER BY due_at LIMIT 100 FOR UPDATE SKIP LOCKED`);
    for (const f of due.rows) {
      const done = () => db.query(`DELETE FROM plot.file_check WHERE workspace_id = $1 AND key = $2`, [f.workspace_id, f.key]);
      if ((await db.query(`SELECT plot.file_in_use($1, $2) AS used`, [f.workspace_id, f.key])).rows[0].used) {
        await done();
        continue;
      }
      const url = await signed(f.workspace_id, 'DELETE', f.key);
      let error: string | null = null;
      if (url) {
        try {
          const res = await fetch(url, { method: 'DELETE' });
          if (!res.ok && res.status !== 404) error = `${res.status} ${(await res.text()).slice(0, 300)}`;
        } catch (err) {
          error = message(err);
        }
      }
      if (error === null) {
        await done();
      } else {
        await db.query(`UPDATE plot.file_check SET error = $3, due_at = now() + interval '1 hour'
                         WHERE workspace_id = $1 AND key = $2`, [f.workspace_id, f.key, `The bucket refused to delete it: ${error}`]);
        console.error(`not removed from workspace ${f.workspace_id}'s bucket: ${f.key} (${error})`);
      }
    }
    await db.query('COMMIT');
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    db.release();
  }
}
