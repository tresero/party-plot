// The script parser, on a real script in the vertical-microdrama-script format.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { notKnown, parseClip, parseScript, titleCase } from "@/studio/script";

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
    // Full names only; "BRADY" speaks but isn't "Brady Cole", so he is someone to flag.
    expect(ep.clips[0].characters).toEqual(["Marta", "Brady"]);
    expect(notKnown(ep.clips.flatMap((c) => c.characters), ep.cast.map((c) => c.name))).toEqual(["Brady"]);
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

describe("who is in a clip", () => {
  it("is names written in full in capitals, never part of one, never a mention", () => {
    const c = parseClip("INT. BAR — NIGHT\nThe pictures show the bar. MARK WARD pours. Mum would hate it, Jo says.",
      ["The Stranger", "Mark", "Mark Ward", "Mum", "Jo"], 1);
    expect(c.characters).toEqual(["Mark Ward"]);
  });
  it("counts each person once when the library and the pasted cast both have them", () => {
    const c = parseClip(`CAST
• OSKAR, 17: tall.
CLIP 4 — ONE — (about 20 s)
INT. BOATHOUSE — NIGHT
The pictures are all OSKAR. Oskar waits.
OSKAR (a whisper): "Now?"`, ["Oskar", "oskar"], 4);
    expect(c.characters).toEqual(["Oskar"]);
  });
  it("takes new characters' descriptions from a pasted cast list", () => {
    const c = parseClip(`CAST
LENA, 12: small, freckled.
CLIP 4 — ONE — (about 20 s)
INT. BOATHOUSE — EVENING
LENA (quick): "Up."`, [], 4);
    expect([c.characters, c.cast]).toEqual([["Lena"], [{ name: "Lena", description: "LENA, 12: small, freckled." }]]);
  });
});

describe("parseClip", () => {
  const names = ["Marta", "Brady Cole"];
  it("reads one clip's block, CLIP line and all", () => {
    const c = parseClip(`CLIP 7 — BRADY CALLS IT — 0:55–1:20
INT. VELVET LOUNGE — BAR — NIGHT
Brady thumbs his phone. Marta watches.
BRADY COLE (low) {Danny's going to want a word.}
MARTA: "Who's Danny?"
PIM (from the door): "Me."`, names, 3);
    expect([c.title, c.duration, c.location?.name, c.characters])
      .toEqual(["Brady Calls It", 25, "Velvet Lounge", ["Brady Cole", "Marta", "Pim"]]); // in the order they appear
    expect(notKnown(c.characters, names)).toEqual(["Pim"]);
  });
  it("takes a block without its CLIP line", () => {
    const c = parseClip("EXT. ROOFTOP — NIGHT\nMARTA stands alone.", names, 3);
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
