// OpenRouter's models as the worker copies them (api.video_model, api.image_model: data is the model as OpenRouter
// describes it), and what a take will roughly cost before anyone pays for it.

export type VideoModelData = {
  id: string;
  name: string;
  supported_durations?: number[] | null;
  supported_resolutions?: string[] | null;
  supported_aspect_ratios?: string[] | null;
  supported_frame_images?: string[] | null;
  pricing_skus?: Record<string, string> | null;
  input_modalities?: { type: string }[] | null;
};
export type VideoModel = { id: string; name: string; data: VideoModelData };
export type ImageModel = { id: string; name: string; data: { supported_parameters?: Record<string, { values?: string[]; max?: number }> } };

/** Best first for microdramas (talking, consistent faces, long clips), then everything else by name. */
export const RECOMMENDED = [
  "alibaba/happywan", "meta/muse-video-2", "bytedance/seedance-2.5", "alibaba/happywan-prime",
  "bytedance/seedance-2.5-flash", "minimax/hailuo-3", "alibaba/wan-3.0", "google/veo-3.1-lite",
];

export const sortModels = <T extends { id: string; name: string }>(models: T[]): T[] =>
  [...models].sort((a, b) => {
    const ra = RECOMMENDED.indexOf(a.id);
    const rb = RECOMMENDED.indexOf(b.id);
    if (ra !== rb) return (ra < 0 ? 999 : ra) - (rb < 0 ? 999 : rb);
    return a.name.localeCompare(b.name);
  });

/** The script's target length, snapped to the nearest length the model can make (as the worker does). */
export const snapDuration = (m: VideoModelData | undefined, target: number | null): number | null => {
  const ds = (m?.supported_durations ?? []).filter((d) => d > 0);
  if (!ds.length || !target) return null;
  return ds.reduce((best, d) => (Math.abs(d - target) < Math.abs(best - target) ? d : best));
};

/** The default resolution for a model: 720p where it has it (sharp enough for phones, half the price of 1080p). */
export const defaultResolution = (m: VideoModelData | undefined): string | undefined => {
  const rs = m?.supported_resolutions ?? [];
  return rs.includes("720p") ? "720p" : rs[0];
};

/**
 * Dollars per second of video for the resolution, from OpenRouter's price list, or null when the model is priced
 * some other way (Seedance by tokens). Prices with audio are preferred, since microdramas have dialogue.
 */
export const pricePerSecond = (m: VideoModelData | undefined, resolution?: string): number | null => {
  const skus = Object.entries(m?.pricing_skus ?? {})
    .filter(([k]) => /second/.test(k) && !/input/.test(k) && !/without_audio/.test(k) && !/minimum/.test(k))
    .map(([k, v]) => ({ k, dollars: Number(v) / (k.startsWith("cents") ? 100 : 1) }))
    .filter((s) => Number.isFinite(s.dollars));
  if (!skus.length) return null;
  const res = /_(\d+p|\dk)$/;
  const exact = resolution ? skus.find((s) => s.k.endsWith(`_${resolution}`)) : undefined;
  const plain = skus.find((s) => !res.test(s.k));
  return (exact ?? plain ?? skus[0]).dollars;
};

/** Roughly what one take costs, or null if it can't be told in advance. */
export const estimate = (m: VideoModelData | undefined, resolution: string | undefined, target: number | null) => {
  const rate = pricePerSecond(m, resolution);
  const seconds = snapDuration(m, target);
  return rate === null || seconds === null ? null : Math.round(rate * seconds * 100) / 100;
};

export const money = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `$${v.toFixed(2)}`);
