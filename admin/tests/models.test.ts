// Cost estimates and lengths, on the real prices OpenRouter lists (worker/tests/fixtures/video-models.json).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  roughly, typicalSeconds,
  defaultResolution, estimate, estimateImages, estimateTake, imagePriceLabel, isFreeImage, isFreeVideo, listedImagePrice,
  pricePerSecond, snapDuration, sortModels, took, type ImageModel, type Paid, type VideoModelData,
} from "@/studio/models";

// Paths are from admin/, where the tests run.
const models = JSON.parse(readFileSync("../worker/tests/fixtures/video-models.json", "utf8")).data as VideoModelData[];
const model = (id: string) => models.find((m) => m.id === id)!;

describe("estimate", () => {
  it("prices HappyWan by resolution: a 25-second 720p take is about $2.50 (it cost $2.48)", () => {
    expect(pricePerSecond(model("alibaba/happywan"), "720p")).toBe(0.1);
    expect(estimate(model("alibaba/happywan"), "720p", 25)).toBe(2.5);
    expect(estimate(model("alibaba/happywan"), "1080p", 25)).toBe(5);
  });
  it("prices Muse Video 2 by output seconds, not its video-input price", () => {
    expect(estimate(model("meta/muse-video-2"), "720p", 25)).toBe(2);
  });
  it("uses Veo's price with audio, for its longest length", () => {
    expect(estimate(model("google/veo-3.1-lite"), "720p", 25)).toBe(0.4);
  });
  it("reads prices given in cents", () => {
    expect(pricePerSecond({ id: "x", name: "x", pricing_skus: { cents_per_video_output_second_720p: "14" } }, "720p")).toBe(0.14);
  });
  it("says nothing for models priced by tokens", () => {
    expect(estimate({ id: "s", name: "s", supported_durations: [5, 10], pricing_skus: { video_tokens: "0.000007" } }, undefined, 10)).toBeNull();
  });
});

describe("lengths and defaults", () => {
  it("snaps to the nearest length the model makes", () => {
    expect(snapDuration(model("google/veo-3.1-lite"), 25)).toBe(8);
    expect(snapDuration(model("alibaba/happywan"), 25)).toBe(25);
  });
  it("defaults to 720p and lists recommended models first", () => {
    expect(defaultResolution(model("alibaba/happywan"))).toBe("720p");
    expect(sortModels(models).map((m) => m.id)).toEqual(["alibaba/happywan", "meta/muse-video-2", "google/veo-3.1-lite"]);
  });
});

// Image prices as OpenRouter lists them on each model's endpoints (copied by the worker into data.prices).
const image = (id: string, prices: ImageModel["data"]["prices"]): ImageModel => ({ id, name: id, data: { prices } });
const seedream = image("bytedance-seed/seedream-5-5", [
  { billable: "output_image", unit: "image", cost_usd: 0.02 },
  { billable: "output_image", unit: "image", cost_usd: 0.035, variant: "high_resolution" },
]);
const flux = image("black-forest-labs/flux.2-pro", [{ billable: "output_image", unit: "megapixel", cost_usd: 0.03 }]);
const banana = image("google/gemini-nano-banana-3", [{ billable: "output_image", unit: "token", cost_usd: 0.00003 }]);
const paid: Paid[] = [
  { kind: "image", model: "google/gemini-nano-banana-3", resolution: null, runs: 3, per_unit: 0.039, typical_seconds: 21.6 },
  { kind: "video", model: "s", resolution: null, runs: 2, per_unit: 0.07, typical_seconds: null },
  { kind: "video", model: "w", resolution: "720p", runs: 4, per_unit: 0.1, typical_seconds: 30 },
];

describe("typical render time", () => {
  it("is per second of video at that resolution, and per job for images", () => {
    expect(typicalSeconds(paid, "video", "w", "720p", 40)).toBe(1200);
    expect(typicalSeconds(paid, "video", "w", "1080p", 40)).toBeNull();
    expect(typicalSeconds(paid, "video", "w", "720p", null)).toBeNull();
    expect(typicalSeconds(paid, "image", "google/gemini-nano-banana-3")).toBe(21.6);
  });
  it("is nothing before a render like it has been timed", () => {
    expect(typicalSeconds(paid, "video", "s", null, 10)).toBeNull();
    expect(typicalSeconds(paid, "image", "other")).toBeNull();
  });
  it("reads roughly", () => {
    expect([roughly(10), roughly(90), roughly(1500), roughly(3900)]).toEqual(["1 min", "2 min", "25 min", "1h 5m"]);
  });
});

describe("image prices", () => {
  it("uses the plain per-image price, not a high-resolution one", () => {
    expect(listedImagePrice(seedream.data)).toBe(0.02);
    expect(estimateImages(seedream, 4, [])).toEqual({ amount: 0.08, from: "list" });
  });
  it("counts an image at the default size as a megapixel", () => {
    expect(estimateImages(flux, 2, [])).toEqual({ amount: 0.06, from: "list" });
  });
  it("prices a model billed by tokens from what the workspace has paid, or not at all", () => {
    expect(listedImagePrice(banana.data)).toBeNull();
    expect(estimateImages(banana, 2, paid)).toEqual({ amount: 0.078, from: "paid" });
    expect(estimateImages(banana, 1, [])).toBeNull();
    expect(imagePriceLabel(banana, [])).toBe("priced by tokens: known after the first image");
    expect(imagePriceLabel(banana, paid)).toBe("about $0.039 an image, from what you've paid");
    expect(imagePriceLabel(seedream, [])).toBe("$0.02 an image");
  });
});

describe("free", () => {
  it("is free only when every listed price is zero", () => {
    expect(isFreeImage(image("x", [{ billable: "output_image", unit: "image", cost_usd: 0 }]).data)).toBe(true);
    expect(isFreeImage(seedream.data)).toBe(false);
    expect(isFreeImage(image("y", []).data)).toBe(false);
    expect(isFreeVideo(model("alibaba/happywan"))).toBe(false);
    expect(isFreeVideo({ id: "z", name: "z", pricing_skus: { duration_seconds: "0" } })).toBe(true);
  });
});

describe("takes priced by tokens", () => {
  it("are estimated from what the workspace has paid per second", () => {
    const s = { id: "s", name: "s", data: { id: "s", name: "s", supported_durations: [5, 10], pricing_skus: { video_tokens: "0.000007" } } };
    expect(estimateTake(s, undefined, 10, paid)).toEqual({ amount: 0.7, from: "paid" });
    expect(estimateTake(s, undefined, 10, [])).toBeNull();
    expect(estimateTake({ id: "alibaba/happywan", name: "h", data: model("alibaba/happywan") }, "720p", 25, paid))
      .toEqual({ amount: 2.5, from: "list" });
  });
});

describe("render times", () => {
  it("shows the two largest units", () => {
    expect([0, 22, 60, 134, 3599, 3780].map(took)).toEqual(["0s", "22s", "1m 0s", "2m 14s", "59m 59s", "1h 3m"]);
  });
});
