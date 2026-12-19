// Thin client for OpenRouter's video and image APIs. Model differences are not hidden here; compile.ts decides what
// each model gets. Every call is paid by the workspace it is for, with that workspace's own key.
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { one } from './db.ts';

// Tests point this at a fake server; the key is only ever sent to this origin or *.openrouter.ai.
const ORIGIN = process.env.OPENROUTER_API_ORIGIN ?? 'https://openrouter.ai';

type Modality = {
  type: string;
  supported_parameters?: Record<string, unknown>;
  supported_inputs?: Record<string, { max?: number }>;
};

export type VideoModel = {
  id: string;
  name: string;
  description?: string;
  supported_durations: number[] | null;
  supported_resolutions: string[] | null;
  supported_aspect_ratios: string[] | null;
  supported_frame_images: string[] | null;
  supported_tasks?: string[] | null;
  generate_audio?: boolean | null;
  pricing_skus?: Record<string, string>;
  required_input_modalities?: string[] | null;
  input_modalities?: Modality[] | null;
  output_modalities?: Modality[] | null;
};

export type ImageModel = {
  id: string;
  name: string;
  description?: string;
  input_modalities?: Modality[] | null;
  supported_parameters?: Record<string, { values?: string[]; min?: number; max?: number }>;
};

export type Job = {
  id: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed' | 'cancelled' | 'expired';
  unsigned_urls?: string[];
  usage?: { cost?: number };
  error?: unknown;
};

export class OpenRouterError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string) {
    super(`OpenRouter ${status}: ${body.slice(0, 500)}`);
    this.status = status;
    this.body = body;
  }
}

async function key(ws: number): Promise<string> {
  const r = await one<{ key: string | null }>('SELECT plot.openrouter_key_for($1) AS key', [ws]);
  if (!r?.key) throw new Error('This workspace has no OpenRouter key: add it under Settings');
  return r.key;
}

const ownHost = new URL(ORIGIN).host;
async function call(ws: number, url: string, init: RequestInit = {}): Promise<Response> {
  const u = new URL(url);
  // Never send the key anywhere but OpenRouter (content URLs can be on regional hosts).
  if (u.host !== ownHost && !u.hostname.endsWith('.openrouter.ai')) throw new Error(`Refusing non-OpenRouter URL ${url}`);
  const headers: Record<string, string> = { Authorization: `Bearer ${await key(ws)}` };
  if (init.body) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { ...init, headers });
  if (!res.ok) throw new OpenRouterError(res.status, await res.text());
  return res;
}

// Public model lists, no key needed.
async function list<T>(path: string): Promise<T[]> {
  const res = await fetch(`${ORIGIN}${path}`);
  if (!res.ok) throw new OpenRouterError(res.status, await res.text());
  return ((await res.json()) as { data: T[] }).data;
}
export const listVideoModels = () => list<VideoModel>('/api/v1/videos/models');
export const listImageModels = () => list<ImageModel>('/api/v1/images/models');

export type Ref =
  | { type: 'image_url'; image_url: { url: string } }
  | { type: 'audio_url'; audio_url: { url: string } };

export type VideoRequest = Record<string, unknown> & {
  model: string;
  prompt: string;
  input_references?: Ref[];
  frame_images?: { type: 'image_url'; image_url: { url: string }; frame_type: 'first_frame' | 'last_frame' }[];
};

export async function submitVideo(ws: number, req: VideoRequest): Promise<Job> {
  return (await (await call(ws, `${ORIGIN}/api/v1/videos`, { method: 'POST', body: JSON.stringify(req) })).json()) as Job;
}

export async function pollVideo(ws: number, jobId: string): Promise<Job> {
  return (await (await call(ws, `${ORIGIN}/api/v1/videos/${encodeURIComponent(jobId)}`)).json()) as Job;
}

// Use the URL exactly as returned: it carries the regional host and output index.
export async function download(ws: number, contentUrl: string, dest: string): Promise<void> {
  const res = await call(ws, contentUrl);
  if (!res.body) throw new Error('Empty download body');
  await pipeline(Readable.fromWeb(res.body as ReadableStream), createWriteStream(dest));
}

export type ImageRequest = { model: string; prompt: string; n?: number; aspect_ratio?: string; input_references?: Ref[] };

export async function generateImages(
  ws: number,
  req: ImageRequest,
): Promise<{ images: { bytes: Buffer; type: string }[]; cost: number | null }> {
  const res = await call(ws, `${ORIGIN}/api/v1/images`, {
    method: 'POST',
    body: JSON.stringify({ ...req, response_format: 'b64_json' }),
  });
  const body = (await res.json()) as { data: { b64_json?: string; media_type?: string }[]; usage?: { cost?: number } };
  return {
    images: body.data
      .filter((d) => d.b64_json)
      .map((d) => ({ bytes: Buffer.from(d.b64_json!, 'base64'), type: d.media_type ?? 'image/png' })),
    cost: body.usage?.cost ?? null,
  };
}
