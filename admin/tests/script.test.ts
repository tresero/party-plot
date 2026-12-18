// The script parser, on a real script in the vertical-microdrama-script format.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseScript, titleCase } from "@/studio/script";

const ep3 = readFileSync("tests/fixtures/ep3.txt", "utf8");

describe("parseScript", () => {
  const ep = parseScript(ep3);
  it("reads the header", () => {
    expect(ep.seriesTitle).toBe("The Velvet Debt");
    expect(ep.number).toBe(3);
    expect(ep.title).toBe("Cash On The Table");
    expect(ep.script).toBe(ep3);
  });
  it("takes the cast with reference images, not off-screen voices", () => {
    expect(ep.cast.map((c) => c.name)).toEqual(["Marta", "Brady Cole"]);
  });
  it("splits the clips with titles, lengths, locations and who is in them", () => {
    expect(ep.clips.map((c) => [c.number, c.title, c.duration])).toEqual([[1, "The Cash Slap", 25], [2, "Brady Calls It", 30]]);
    expect(ep.clips[0].location?.name).toBe("Velvet Lounge");
    expect(ep.clips[0].characters).toEqual(["Marta", "Brady Cole"]);
    expect(ep.clips[0].prompt).toMatch(/^INT\. VELVET LOUNGE/);
  });
  it("refuses text that is not a script", () => {
    expect(() => parseScript("hello")).toThrow(/EPISODE N/);
  });
});

describe("titleCase", () => {
  it("fixes all-caps and leaves mixed case alone", () => {
    expect(titleCase("THE CASH SLAP")).toBe("The Cash Slap");
    expect(titleCase("McKay's Bar")).toBe("McKay's Bar");
  });
});
