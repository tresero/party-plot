// Minimal routing, JSON helpers and file serving (with Range, so <video> can seek).
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { HttpError } from './db.ts';

export type Handler = (args: { params: string[]; body: () => Promise<any>; req: IncomingMessage; res: ServerResponse }) => Promise<unknown>;
export type Route = [method: string, pattern: RegExp, handler: Handler];

export const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
};

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 80_000_000) throw new HttpError(413, 'Request too large');
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

export async function dispatch(routes: Route[], req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  for (const [method, pattern, handler] of routes) {
    const m = method === req.method ? pattern.exec(path) : null;
    if (!m) continue;
    const out = await handler({ params: m.slice(1), body: () => readJson(req), req, res });
    if (!res.headersSent) json(res, req.method === 'POST' ? 201 : 200, out ?? { ok: true });
    return true;
  }
  return false;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.mp4': 'video/mp4', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
};

export async function sendFile(req: IncomingMessage, res: ServerResponse, root: string, name: string): Promise<void> {
  const path = resolve(root, decodeURIComponent(name));
  const info = path.startsWith(resolve(root) + sep) ? await stat(path).catch(() => null) : null;
  if (!info?.isFile()) {
    res.writeHead(404).end('Not found');
    return;
  }
  const type = TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
    if (start > end || start >= info.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }).end();
      return;
    }
    res.writeHead(206, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${info.size}`, 'Content-Length': end - start + 1 });
    createReadStream(path, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': info.size });
  createReadStream(path).pipe(res);
}
