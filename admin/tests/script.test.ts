// The script parser, on a real script in the vertical-microdrama-script format.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseClip, parseScript, titleCase } from "@/studio/script";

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

describe("cast lines", () => {
  it("are read with or without a dash, when the name is in capitals", () => {
    const ep = parseScript(`HARBOR LIGHTS — EPISODE 1: LOW TIDE

CAST & NEW CHARACTERS (FOR REFERENCE IMAGES)

OSKAR, 17: the oldest. Tall, thin.
- LENA, 12: small, freckled.
Pim is asleep (a note, not a cast line).
CLIP 1 — ONE — (about 20 s)
INT. BOATHOUSE — EVENING
Oskar and Lena.`);
    expect(ep.cast.map((c) => c.name)).toEqual(["Oskar", "Lena"]);
  });
});

describe("parseClip", () => {
  const names = ["Marta", "Brady Cole"];
  it("reads one clip's block, CLIP line and all", () => {
    const c = parseClip(`CLIP 7 — BRADY CALLS IT — 0:55–1:20
INT. VELVET LOUNGE — BAR — NIGHT
Brady thumbs his phone. Marta watches.
BRADY (low) {Danny's going to want a word.}`, names, 3);
    expect([c.title, c.duration, c.location?.name, c.characters]).toEqual(["Brady Calls It", 25, "Velvet Lounge", ["Marta", "Brady Cole"]]);
  });
  it("takes a block without its CLIP line", () => {
    const c = parseClip("EXT. ROOFTOP — NIGHT\nMarta alone.", names, 3);
    expect([c.title, c.duration, c.location?.name, c.characters]).toEqual(["Clip 3", null, "Rooftop", ["Marta"]]);
  });
  it("only the first clip when several are pasted", () => {
    expect(parseClip("CLIP 1 — ONE\nMarta.\nCLIP 2 — TWO\nBrady.", names, 3).prompt).toBe("Marta.");
  });
  it("reads a place at the end of the CLIP line", () => {
    const c = parseClip(`CLIP 2 — COLD SOUP AGAIN — 0:00–0:30 (about 30 s) INT. BOATHOUSE KITCHEN — EVENING

The pictures of the tall boy are all OSKAR. The small girl is LENA. The little one is PIM.
Nobody else is here.`, ["Oskar", "Lena", "Pim"], 2);
    expect([c.title, c.duration, c.location?.name, c.characters])
      .toEqual(["Cold Soup Again", 30, "Boathouse Kitchen", ["Oskar", "Lena", "Pim"]]);
    expect(c.prompt.startsWith("INT. BOATHOUSE KITCHEN — EVENING\n\nThe pictures")).toBe(true);
  });
  it("refuses an empty clip", () => {
    expect(() => parseClip("CLIP 4 — NOTHING", names, 4)).toThrow(/Paste the clip/);
  });
});
