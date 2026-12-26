// Thin client for OpenRouter's video and image APIs. Model differences are not hidden here; compile.ts decides what
// each model gets. Every call is paid by the workspace it is for, with that workspace's own key.
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { one, pool } from './db.ts';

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
  /** Added by the worker: what each image costs, from the model's endpoints (every host's lines for output). */
  prices?: Price[];
};

/** One line of an image endpoint's price list, e.g. 0.04 per image, 0.03 per megapixel or 0.00003 per token. */
export type Price = { billable: string; unit: string; cost_usd: number; variant?: string };

export type Job = {
  id: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed' | 'cancelled' | 'expired';
  unsigned_urls?: string[];
  generation_id?: string;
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

/** What an image model's hosts charge for what they make. */
export async function imagePrices(id: string): Promise<Price[]> {
  const res = await fetch(`${ORIGIN}/api/v1/images/models/${id}/endpoints`);
  if (!res.ok) throw new OpenRouterError(res.status, await res.text());
  const { endpoints } = (await res.json()) as { endpoints?: { pricing?: Price[] }[] };
  return (endpoints ?? []).flatMap((e) => e.pricing ?? []).filter((p) => p.billable.startsWith('output'));
}

// Training ---------------------------------------------------------------------------------------
// Marked, never refused (as in books-admin). Every generation first asks for hosts that don't train on what they're
// sent; OpenRouter says when that leaves none (its "Filter by Data Policy" routing step), before anything is made or
// charged, and it is sent again allowing them. The model's table records what was learnt, for the admin's badge.

export type Provider = { data_collection: 'deny' | 'allow' };

export function refusedForTraining(err: unknown): boolean {
  if (!(err instanceof OpenRouterError) || err.status < 400 || err.status >= 500) return false;
  try {
    const e = (JSON.parse(err.body) as { error?: { message?: string; metadata?: { failed_routing_step?: string } } }).error;
    return e?.metadata?.failed_routing_step === 'Filter by Data Policy' || /data policy/i.test(e?.message ?? '');
  } catch {
    return /data policy/i.test(err.body);
  }
}

export async function preferringNoTraining<T>(
  table: 'plot.video_model' | 'plot.image_model', model: string, send: (p: Provider) => Promise<T>,
): Promise<T> {
  const learnt = (trains: boolean) => pool.query(`UPDATE ${table} SET trains = $2 WHERE id = $1`, [model, trains]);
  try {
    const out = await send({ data_collection: 'deny' });
    await learnt(false);
    return out;
  } catch (err) {
    if (!refusedForTraining(err)) throw err;
    await learnt(true);
    return send({ data_collection: 'allow' });
  }
}

export type ImageRef = { type: 'image_url'; image_url: { url: string } };
export type AudioRef = { type: 'audio_url'; audio_url: { url: string } };
export type Ref = ImageRef | AudioRef;

export type VideoRequest = Record<string, unknown> & {
  model: string;
  prompt: string;
  provider?: Provider;
  input_references?: Ref[];
  frame_images?: (ImageRef & { frame_type: 'first_frame' | 'last_frame' })[];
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

export type ImageRequest = {
  model: string; prompt: string; n?: number; aspect_ratio?: string; input_references?: Ref[]; provider?: Provider;
};

export async function generateImages(
  ws: number,
  req: ImageRequest,
): Promise<{ images: { bytes: Buffer; type: string }[]; cost: number | null; generationId: string | null }> {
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
    generationId: res.headers.get('x-generation-id'),
  };
}

/** What OpenRouter charged for a generation, from its record of it; null while it has none yet. */
export async function generationCost(ws: number, id: string): Promise<number | null> {
  try {
    const res = await call(ws, `${ORIGIN}/api/v1/generation?id=${encodeURIComponent(id)}`);
    const cost = ((await res.json()) as { data?: { total_cost?: number } }).data?.total_cost;
    return typeof cost === 'number' ? cost : null;
  } catch (err) {
    if (err instanceof OpenRouterError && err.status === 404) return null;
    throw err;
  }
}
