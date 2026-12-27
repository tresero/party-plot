// OpenRouter's models as the worker copies them (api.video_model, api.image_model: data is the model as OpenRouter
// describes it, with an image model's prices added from its endpoints), what a take or an image will roughly cost
// before anyone pays for it, and how that reads in a model picker. When OpenRouter's price list can't say (a model
// priced by tokens), the estimate is what this workspace has paid for that model before (api.model_cost).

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
/** One line of an image model's price list (worker/src/openrouter.ts, Price). */
export type ImagePrice = { billable: string; unit: string; cost_usd: number; variant?: string };
export type ImageModelData = {
  supported_parameters?: Record<string, { values?: string[]; max?: number }>;
  prices?: ImagePrice[] | null;
};
/** trains: every host may train on what it is sent (true), one doesn't (false), not known until first used (null). */
export type VideoModel = { id: string; name: string; data: VideoModelData; trains?: boolean | null };
export type ImageModel = { id: string; name: string; data: ImageModelData; trains?: boolean | null };
/** What the workspace has really paid per model (api.model_cost), and how long its renders usually take: typical_seconds
 *  per second of video, or per image job. */
export type Paid = {
  kind: "video" | "image"; model: string; resolution: string | null; runs: number; per_unit: number; typical_seconds: number | null;
};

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
/** A unit price, which can be a fraction of a cent: $0.10, $0.007. */
export const price = (v: number) => (v >= 0.1 ? `$${v.toFixed(2)}` : `$${Number(v.toPrecision(2))}`);
/** How long a render took, in the two largest units: 22s, 2m 14s, 1h 3m. */
export const took = (seconds: number) => {
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
  return h ? `${h}h ${m}m` : m ? `${m}m ${s}s` : `${s}s`;
};

/** Free: every price OpenRouter lists for it is zero. */
export const isFreeVideo = (m: VideoModelData | undefined) => {
  const vs = Object.values(m?.pricing_skus ?? {}).map(Number);
  return vs.length > 0 && vs.every((v) => v === 0);
};
export const isFreeImage = (m: ImageModelData | undefined) =>
  !!m?.prices?.length && m.prices.every((p) => p.cost_usd === 0);

/**
 * One image's price from the list: the plain per-image price (not a high-resolution variant), a per-megapixel one
 * (an image at the default size is about a megapixel) or a per-request one; null when it is priced by tokens.
 */
export const listedImagePrice = (m: ImageModelData | undefined): number | null => {
  const lines = (m?.prices ?? []).filter((p) => p.billable === "output_image" || p.unit === "request");
  const cheapest = (unit: string, plain = false) => {
    const xs = lines.filter((p) => p.unit === unit && (!plain || !p.variant)).map((p) => p.cost_usd);
    return xs.length ? Math.min(...xs) : null;
  };
  return cheapest("image", true) ?? cheapest("image") ?? cheapest("megapixel") ?? cheapest("request");
};

/** An estimate, and where it comes from: OpenRouter's price list, or what this workspace has paid before. */
export type Estimate = { amount: number; from: "list" | "paid" } | null;
const round = (v: number) => Math.round(v * 1000) / 1000;
const paidFor = (paid: Paid[], kind: Paid["kind"], model: string, resolution?: string | null) =>
  paid.find((p) => p.kind === kind && p.model === model && (kind === "image" || (p.resolution ?? null) === (resolution ?? null)));

/** About how long a render usually takes here, in seconds: videos by resolution and length, images per job. */
export const typicalSeconds = (paid: Paid[], kind: Paid["kind"], model: string, resolution?: string | null,
  length?: number | null): number | null => {
  const t = paidFor(paid, kind, model, resolution)?.typical_seconds;
  if (t == null) return null;
  if (kind === "image") return t;
  return length ? t * length : null;
};

/** A rough length of time: "1 min", "25 min", "1h 5m". */
export const roughly = (seconds: number) => {
  const m = Math.max(1, Math.round(seconds / 60));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
};

export const estimateTake = (m: VideoModel | undefined, resolution: string | undefined, target: number | null, paid: Paid[]): Estimate => {
  const listed = estimate(m?.data, resolution, target);
  if (listed !== null) return { amount: listed, from: "list" };
  const seconds = snapDuration(m?.data, target);
  const before = m && paidFor(paid, "video", m.id, resolution);
  return before && seconds !== null ? { amount: round(before.per_unit * seconds), from: "paid" } : null;
};

export const estimateImages = (m: ImageModel | undefined, n: number, paid: Paid[]): Estimate => {
  const listed = listedImagePrice(m?.data);
  if (listed !== null) return { amount: round(listed * n), from: "list" };
  const before = m && paidFor(paid, "image", m.id);
  return before ? { amount: round(before.per_unit * n), from: "paid" } : null;
};

/** How a video model's price reads in the picker, at its default resolution. */
export const videoPriceLabel = (m: VideoModel, paid: Paid[]): string => {
  const res = defaultResolution(m.data);
  const rate = pricePerSecond(m.data, res);
  if (rate !== null) return `${price(rate)} a second${res ? ` at ${res}` : ""}`;
  const before = paidFor(paid, "video", m.id, res);
  return before ? `about ${price(before.per_unit)} a second, from what you've paid` : "priced by tokens: known after the first take";
};

export const imagePriceLabel = (m: ImageModel, paid: Paid[]): string => {
  const listed = listedImagePrice(m.data);
  if (listed !== null) return `${price(listed)} an image`;
  const before = paidFor(paid, "image", m.id);
  if (before) return `about ${price(before.per_unit)} an image, from what you've paid`;
  return m.data.prices?.length ? "priced by tokens: known after the first image" : "price unknown";
};
