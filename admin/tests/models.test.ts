// Cost estimates and lengths, on the real prices OpenRouter lists (worker/tests/fixtures/video-models.json).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { defaultResolution, estimate, pricePerSecond, snapDuration, sortModels, type VideoModelData } from "@/studio/models";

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
