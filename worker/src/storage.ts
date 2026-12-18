// Files in a workspace's bucket. Links are signed by the database (plot.sign_url), which alone holds the secret key;
// files are named by their SHA-256 (plot.file_key), so saving the same bytes twice stores them once.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { one } from './db.ts';

export async function signUrl(ws: number, method: 'GET' | 'PUT', key: string, downloadName?: string): Promise<string> {
  const r = await one<{ url: string | null }>('SELECT plot.sign_url($1, $2, $3, $4) AS url', [ws, method, key, downloadName ?? null]);
  if (!r?.url) throw new Error(`Workspace ${ws} has no storage set up`);
  return r.url;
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

const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

// An image from the bucket as a data URL: works for every model and needs no public link.
export async function imageDataUrl(ws: number, key: string): Promise<string> {
  const res = await fetch(await signUrl(ws, 'GET', key));
  if (!res.ok) throw new Error(`Reading ${key} from the bucket failed: ${res.status}`);
  const type = TYPES[key.split('.').pop() ?? ''] ?? 'image/png';
  return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
}
