// Turns a clip and its library elements into one model's request. Each model gets what it actually accepts: frames,
// how many reference images, voice samples, the audio flag, durations. Pure, so it is tested without a database.
import type { VideoModel } from './openrouter.ts';

export type ClipElement = {
  kind: 'character' | 'location' | 'prop';
  name: string;
  voice_key: string | null;
  images: string[]; // bucket keys, primary first (plot.reference_images)
  look?: { name: string; description: string } | null; // the look it is in for this clip
};

export type Inputs = {
  images: { key: string; label: string }[];
  voices: { key: string; label: string }[];
  first_frame?: string;
};

export type Compiled = { prompt: string; params: Record<string, unknown>; inputs: Inputs };

// Reference-image budget per model. HappyWan's 50 is documented; the others are conservative until a run proves more.
const IMAGE_BUDGET: Record<string, number> = { 'alibaba/happywan': 50, 'alibaba/happywan-prime': 50 };
const DEFAULT_BUDGET = 4;

const supportsParam = (m: VideoModel, p: string) =>
  !!m.output_modalities?.some((o) => o.supported_parameters && p in o.supported_parameters);
const accepts = (m: VideoModel, type: string) => !!m.input_modalities?.some((i) => i.type === type);

// Usable from a script: needs nothing but text (frames and references are optional extras).
export const usable = (m: VideoModel) => !m.required_input_modalities?.some((t) => t !== 'text');

// The script's target length, snapped to the nearest length the model can make.
export function snapDuration(m: VideoModel, target: number | null): number | undefined {
  const ds = (m.supported_durations ?? []).filter((d) => d > 0);
  if (!ds.length || !target) return undefined;
  return ds.reduce((best, d) => (Math.abs(d - target) < Math.abs(best - target) ? d : best));
}

// "Brady (character)", or in a look "Brady (character; look: Suit, navy three-piece suit)".
const label = (e: ClipElement) =>
  `${e.name} (${e.kind}${e.look ? `; look: ${[e.look.name, e.look.description].filter(Boolean).join(', ')}` : ''})`;

function referenceImages(m: VideoModel, elements: ClipElement[]): Inputs['images'] {
  if (!accepts(m, 'image')) return [];
  const budget = IMAGE_BUDGET[m.id] ?? DEFAULT_BUDGET;
  const withImages = elements.filter((e) => e.images.length);
  // Round-robin: every element gets its primary image before anyone gets a second angle.
  const out: Inputs['images'] = [];
  for (let round = 0; out.length < budget; round++) {
    const batch = withImages.filter((e) => e.images[round]);
    if (!batch.length) break;
    for (const e of batch) if (out.length < budget) out.push({ key: e.images[round], label: label(e) });
  }
  return out;
}

/** The references, named in the order they are sent, appended to a prompt. Library images use it too. */
export function legend(images: Inputs['images'], voices: Inputs['voices'] = []): string {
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
  resolution: string | null,
  elements: ClipElement[],
  firstFrame: string | null,
): Compiled {
  if (m.supported_aspect_ratios && !m.supported_aspect_ratios.includes(aspect)) {
    throw new Error(`${m.id} can't make ${aspect} (only ${m.supported_aspect_ratios.join(', ')})`);
  }
  if (resolution && m.supported_resolutions && !m.supported_resolutions.includes(resolution)) {
    throw new Error(`${m.id} can't make ${resolution} (only ${m.supported_resolutions.join(', ')})`);
  }
  const params: Record<string, unknown> = { aspect_ratio: aspect };
  const duration = snapDuration(m, clip.duration);
  if (duration) params.duration = duration;
  if (resolution) params.resolution = resolution;
  // Dialogue is the point of a microdrama: ask for audio wherever the flag exists. Models that always make audio
  // (Muse Video 2) reject the flag, so it is left off there.
  if (supportsParam(m, 'generate_audio')) params.generate_audio = true;

  const images = referenceImages(m, elements);
  const voices = accepts(m, 'audio')
    ? elements.filter((e) => e.voice_key).map((e) => ({ key: e.voice_key!, label: `${e.name}'s voice` }))
    : [];
  const inputs: Inputs = { images, voices };
  if (firstFrame && m.supported_frame_images?.includes('first_frame')) inputs.first_frame = firstFrame;

  return { prompt: clip.prompt + legend(images, voices), params, inputs };
}
