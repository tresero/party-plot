// Turns a clip + its library elements into one take per chosen model. Each model gets what it
// actually accepts: frames, how many reference images, voice links, audio flag, durations.
import { HttpError, type Inputs, type Params } from './db.ts';
import type { VideoModel } from './openrouter.ts';

export type Pick = { model: string; resolution?: string };

export type ClipElement = {
  kind: 'character' | 'location' | 'prop';
  name: string;
  voice_url: string | null;
  images: string[]; // primary first
};

// Reference-image budget per model. HappyWan's 50 is documented; the others are conservative
// guesses until a live run proves more works.
const IMAGE_BUDGET: Record<string, number> = { 'alibaba/happywan': 50, 'alibaba/happywan-prime': 50 };
const DEFAULT_BUDGET = 4;

const supportsParam = (m: VideoModel, p: string) => !!m.output_modalities?.some((o) => o.supported_parameters && p in o.supported_parameters);
const accepts = (m: VideoModel, type: string) => !!m.input_modalities?.some((i) => i.type === type);

// The script's target length, snapped to the nearest length the model can make.
export function snapDuration(m: VideoModel, target: number | null): number | undefined {
  const ds = (m.supported_durations ?? []).filter((d) => d > 0);
  if (!ds.length || !target) return undefined;
  return ds.reduce((best, d) => (Math.abs(d - target) < Math.abs(best - target) ? d : best));
}

function referenceImages(m: VideoModel, elements: ClipElement[]): Inputs['images'] {
  if (!accepts(m, 'image')) return [];
  const budget = IMAGE_BUDGET[m.id] ?? DEFAULT_BUDGET;
  const withImages = elements.filter((e) => e.images.length);
  // Round-robin: every element gets its primary image before anyone gets a second angle.
  const out: Inputs['images'] = [];
  for (let round = 0; out.length < budget; round++) {
    const batch = withImages.filter((e) => e.images[round]);
    if (!batch.length) break;
    for (const e of batch) if (out.length < budget) out.push({ path: e.images[round], label: `${e.name} (${e.kind})` });
  }
  return out;
}

function legend(images: Inputs['images'], voices: Inputs['voices']): string {
  const seen = new Map<string, number[]>();
  images.forEach((img, i) => seen.set(img.label, [...(seen.get(img.label) ?? []), i + 1]));
  const lines = [...seen].map(([label, ns]) => `${ns.length > 1 ? 'images' : 'image'} ${ns.join(', ')}: ${label}`);
  voices.forEach((v, i) => lines.push(`audio ${i + 1}: ${v.label}`));
  return lines.length ? `\n\nReferences — ${lines.join('; ')}.` : '';
}

export function compileTake(
  m: VideoModel,
  clip: { prompt: string; duration: number | null },
  aspect: string,
  elements: ClipElement[],
  pick: Pick,
  firstFrame: string | undefined,
): { model: string; prompt: string; params: Params; inputs: Inputs } {
  if (m.supported_aspect_ratios && !m.supported_aspect_ratios.includes(aspect)) {
    throw new HttpError(400, `${m.id} can't do ${aspect} (only ${m.supported_aspect_ratios.join(', ')})`);
  }
  if (pick.resolution && m.supported_resolutions && !m.supported_resolutions.includes(pick.resolution)) {
    throw new HttpError(400, `${m.id} can't do ${pick.resolution} (only ${m.supported_resolutions.join(', ')})`);
  }
  const params: Params = { aspect_ratio: aspect };
  const duration = snapDuration(m, clip.duration);
  if (duration) params.duration = duration;
  if (pick.resolution) params.resolution = pick.resolution;
  // Dialogue is the point of a microdrama: ask for audio wherever the flag exists.
  // Models that always generate audio (Muse Video 2) reject the flag, so it is left off there.
  if (supportsParam(m, 'generate_audio')) params.generate_audio = true;

  const images = referenceImages(m, elements);
  const voices = accepts(m, 'audio')
    ? elements.filter((e) => e.voice_url).map((e) => ({ url: e.voice_url!, label: `${e.name}'s voice` }))
    : [];
  const inputs: Inputs = { images, voices };
  if (firstFrame && m.supported_frame_images?.includes('first_frame')) inputs.first_frame = firstFrame;

  return { model: m.id, prompt: clip.prompt + legend(images, voices), params, inputs };
}
