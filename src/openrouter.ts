// Thin client for OpenRouter's video and image APIs. Model differences are not hidden here;
// compile.ts decides what each model gets.
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import type { Params } from './db.ts';

const ORIGIN = process.env.OPENROUTER_API_ORIGIN ?? 'https://openrouter.ai';

type Modality = { type: string; supported_parameters?: Record<string, unknown>; supported_inputs?: Record<string, { max?: number }> };

export type VideoModel = {
  id: string; name: string; description: string;
  supported_durations: number[] | null;
  supported_resolutions: string[] | null;
  supported_aspect_ratios: string[] | null;
  supported_frame_images: string[] | null;
  supported_tasks: string[] | null;
  generate_audio: boolean | null;
  pricing_skus: Record<string, string>;
  required_input_modalities: string[] | null;
  input_modalities: Modality[] | null;
  output_modalities: Modality[] | null;
};

export type ImageModel = {
  id: string; name: string; description: string;
  input_modalities: Modality[] | null;
  supported_parameters: Record<string, { values?: string[]; min?: number; max?: number }>;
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

function key(): string {
  const k = process.env.OPENROUTER_API_KEY;
  if (!k || k.includes('...')) throw new Error('OPENROUTER_API_KEY is not set in .env');
  return k;
}

async function call(url: string, init: RequestInit = {}): Promise<Response> {
  const host = new URL(url).hostname;
  // Never send the key anywhere but OpenRouter (content URLs can be regional hosts).
  if (host !== 'openrouter.ai' && !host.endsWith('.openrouter.ai')) throw new Error(`Refusing non-OpenRouter URL ${url}`);
  const headers: Record<string, string> = { Authorization: `Bearer ${key()}` };
  if (init.body) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { ...init, headers });
  if (!res.ok) throw new OpenRouterError(res.status, await res.text());
  return res;
}

// Public model lists, no key needed. Cached for an hour.
const cache = new Map<string, { at: number; data: unknown }>();
async function cachedList<T>(path: string): Promise<T[]> {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < 3_600_000) return hit.data as T[];
  const res = await fetch(`${ORIGIN}${path}`);
  if (!res.ok) throw new OpenRouterError(res.status, await res.text());
  const { data } = (await res.json()) as { data: T[] };
  cache.set(path, { at: Date.now(), data });
  return data;
}
export const listVideoModels = () => cachedList<VideoModel>('/api/v1/videos/models');
export const listImageModels = () => cachedList<ImageModel>('/api/v1/images/models');

type Ref =
  | { type: 'image_url'; image_url: { url: string } }
  | { type: 'audio_url'; audio_url: { url: string } };

export type VideoRequest = Params & {
  model: string;
  prompt: string;
  input_references?: Ref[];
  frame_images?: { type: 'image_url'; image_url: { url: string }; frame_type: 'first_frame' | 'last_frame' }[];
};

export async function submitVideo(req: VideoRequest): Promise<Job> {
  return (await (await call(`${ORIGIN}/api/v1/videos`, { method: 'POST', body: JSON.stringify(req) })).json()) as Job;
}

export async function pollVideo(jobId: string): Promise<Job> {
  return (await (await call(`${ORIGIN}/api/v1/videos/${encodeURIComponent(jobId)}`)).json()) as Job;
}

// Use the URL exactly as returned: it carries the regional host and output index.
export async function download(contentUrl: string, dest: string): Promise<void> {
  const res = await call(contentUrl);
  if (!res.body) throw new Error('Empty download body');
  await pipeline(Readable.fromWeb(res.body as ReadableStream), createWriteStream(dest));
}

export type ImageRequest = {
  model: string;
  prompt: string;
  n?: number;
  aspect_ratio?: string;
  input_references?: Ref[];
};

export async function generateImages(req: ImageRequest): Promise<{ images: { bytes: Buffer; type: string }[]; cost: number | null }> {
  const res = await call(`${ORIGIN}/api/v1/images`, { method: 'POST', body: JSON.stringify({ ...req, response_format: 'b64_json' }) });
  const body = (await res.json()) as { data: { b64_json?: string; media_type?: string }[]; usage?: { cost?: number } };
  return {
    images: body.data.filter((d) => d.b64_json).map((d) => ({ bytes: Buffer.from(d.b64_json!, 'base64'), type: d.media_type ?? 'image/png' })),
    cost: body.usage?.cost ?? null,
  };
}
