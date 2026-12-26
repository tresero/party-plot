// Parses reading copy in the vertical-microdrama-script format into what api.import_script takes:
//   SERIES — EPISODE 3: TITLE / CAST & NEW CHARACTERS … / CLIP 1 — BEAT TITLE — 0:00–0:25 (about 25 s) / INT. PLACE — …
// Runs in the browser, so the person sees what will be imported before anything is saved.
import type { ParsedEpisode } from "@/lib/data-provider";

export type ParsedCast = ParsedEpisode["cast"][number];
type ParsedClip = ParsedEpisode["clips"][number];

const DASH = /\s+[—–-]+\s+/;
const CLIP_LINE = /^\s*CLIP\s+\d+\b/i;

// "THE CASH SLAP" → "The Cash Slap"; mixed-case titles are left alone.
export const titleCase = (s: string): string =>
  s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s'"(-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : s;

const seconds = (t: string): number => t.split(':').reduce((acc, n) => acc * 60 + Number(n), 0);

// A cast line: "- MARTA, 29: …", or without the dash when the name is in capitals ("OSKAR, 17: …").
const CAST_LINE = /^\s*(?:[-•*]\s+|(?=\p{Lu}[\p{Lu} .'’-]*[,:(]))/u;

function parseCast(lines: string[]): ParsedCast[] {
  return lines
    .filter((l) => CAST_LINE.test(l))
    .map((l) => l.replace(/^\s*[-•*]\s+/, '').trim())
    .filter((l) => !/off-?screen|text-only|screen-text|no reference image/i.test(l))
    .map((l) => {
      const name = l.split(/[,:(]/)[0].trim();
      return { name: titleCase(name), description: l };
    })
    .filter((c) => c.name.length > 0 && c.name.length < 40);
}

function parseLocation(slugline: string): ParsedCast | null {
  const m = /^(?:INT\.?\/EXT\.?|EXT\.?\/INT\.?|INT\.?|EXT\.?)\s+(.+)$/i.exec(slugline.trim());
  if (!m) return null;
  const description = m[1].replace(/\s*\((CONTINUOUS|LATER|MOMENTS LATER)\)\s*$/i, '').trim();
  return { name: titleCase(description.split(DASH)[0].trim()), description: slugline.trim() };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Who speaks a line: a name in capitals, a direction in brackets, then the line: MARTA (bright) {Count it.} or
// OSKAR (low): "Not again."
const SPEAKER = /(\p{Lu}[\p{Lu}'’.-]*(?: \p{Lu}[\p{Lu}'’.-]*)*)\s*\([^)]*\)\s*(?:\{|:\s*["“])/gu;

/** Who is in a clip, each once: names written in full in capitals, as the format writes whoever is there (introduced,
 *  "OSKAR (17, …)"-style, or speaking), then anyone else who speaks a line. A name only mentioned ("Mum brought
 *  it", "Jo is silent") doesn't count. */
function whoIsIn(names: string[], body: string): string[] {
  const at = new Map<string, { name: string; pos: number }>(); // by lower-case name: where they first appear
  const add = (name: string, pos: number) => {
    const k = name.toLowerCase();
    if (!at.has(k) || at.get(k)!.pos > pos) at.set(k, { name: at.get(k)?.name ?? name, pos });
  };
  // Longest first, and a name found is blanked out (same length), so "MARK WARD" isn't also "Mark".
  let rest = body;
  for (const n of [...names].sort((a, b) => b.length - a.length)) {
    const re = new RegExp(`(^|[^\\p{L}])${escape(n.toUpperCase())}(?![\\p{L}])`, 'gu');
    rest = rest.replace(re, (m, before: string, pos: number) => {
      add(n, pos + before.length);
      return before + ' '.repeat(m.length - before.length);
    });
  }
  for (const m of body.matchAll(SPEAKER)) add(titleCase(m[1]), m.index);
  return [...at.values()].sort((x, y) => x.pos - y.pos).map((x) => x.name);
}

/** The names among who is in a clip (or several) that the library and cast don't have, to flag before saving. */
export const notKnown = (characters: string[], known: string[]): string[] => {
  const k = new Set(known.map((n) => n.toLowerCase()));
  return [...new Set(characters)].filter((n) => !k.has(n.toLowerCase()));
};

// The CAST section, if there is one: from its heading to the first clip.
function castOf(lines: string[]): ParsedCast[] {
  const start = lines.findIndex((l) => /^\s*CAST\b/i.test(l));
  if (start < 0) return [];
  const end = lines.findIndex((l, i) => i > start && CLIP_LINE.test(l));
  return parseCast(lines.slice(start + 1, end < 0 ? lines.length : end));
}

// One clip's block: its "CLIP n — TITLE — 0:00–0:25 (about 25 s)" line, if any, then its slugline, action and dialogue.
function readClip(block: string[], names: string[], fallback: number): ParsedClip {
  const head = CLIP_LINE.test(block[0] ?? '') ? block[0].trim() : '';
  const rest = head ? block.slice(1) : block;
  const about = /about\s+(\d+)\s*s/i.exec(head);
  const range = /(\d+:\d{2})\s*[–-]\s*(\d+:\d{2})/.exec(head);
  const body = rest.join('\n').trim();
  // The place line, on a line of its own or at the end of the CLIP line ("… (about 30 s) INT. BOATHOUSE — EVENING").
  const inline = /\b((?:INT|EXT)\b\.?\s.*)$/.exec(head)?.[1];
  const slugline = rest.find((l) => /^\s*(INT|EXT)\b/i.test(l)) ?? inline;
  return {
    number: head ? Number(/CLIP\s+(\d+)/i.exec(head)![1]) : fallback,
    title: titleCase(head.split(DASH)[1]?.replace(/\s*\d+:\d{2}.*$/, '').trim() || `Clip ${fallback}`),
    duration: about ? Number(about[1]) : range ? seconds(range[2]) - seconds(range[1]) : null,
    prompt: slugline === inline && inline ? `${inline}\n\n${body}` : body, // the place goes to the model too
    location: slugline ? parseLocation(slugline) : null,
    characters: whoIsIn(names, body),
  };
}

/** One more clip's block, for "Add another clip": with or without its "CLIP n — …" line, and the CAST section if it was
 *  pasted too (for new characters' descriptions). Its number is next if it has none (api.add_clip numbers it anyway).
 *  Characters are the library's and the cast's names written in full, and whoever speaks. */
export function parseClip(text: string, libraryNames: string[], next: number): ParsedClip & { cast: ParsedCast[] } {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const cast = castOf(lines);
  const start = lines.findIndex((l) => CLIP_LINE.test(l));
  const end = start < 0 ? -1 : lines.findIndex((l, i) => i > start && CLIP_LINE.test(l));
  const block = start < 0 ? lines : lines.slice(start, end < 0 ? lines.length : end);
  const clip = readClip(block, [...libraryNames, ...cast.map((c) => c.name)], next);
  if (!clip.prompt) throw new Error("Paste the clip's script: its place line, action and dialogue");
  return { ...clip, cast };
}

/** A whole episode. Characters in each clip are the cast's and the library's names written in full, and whoever
 *  speaks. */
export function parseScript(text: string, libraryNames: string[] = []): ParsedEpisode & { seriesTitle: string | null } {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const header = lines.find((l) => /EPISODE\s+\d+/i.test(l)) ?? '';
  const ep = /^(.*?)\s*[—–-]*\s*EPISODE\s+(\d+)\s*[:—–-]?\s*(.*)$/i.exec(header.trim());
  if (!ep) throw new Error('Could not find the "SERIES — EPISODE N: TITLE" header line');

  const clipStarts = lines.flatMap((l, i) => (CLIP_LINE.test(l) ? [i] : []));
  if (!clipStarts.length) throw new Error('No "CLIP 1 — …" blocks found');

  const cast = castOf(lines);
  const names = [...cast.map((c) => c.name), ...libraryNames];
  const clips = clipStarts.map((start, i) => readClip(lines.slice(start, clipStarts[i + 1] ?? lines.length), names, i + 1));

  return {
    seriesTitle: ep[1].trim() ? titleCase(ep[1].trim()) : null,
    number: Number(ep[2]),
    title: titleCase(ep[3].trim() || `Episode ${ep[2]}`),
    script: text,
    cast,
    clips,
  };
}
