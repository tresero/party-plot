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

// A character is "in" a clip if their name (or first name) appears in it.
const mentioned = (names: string[], body: string) =>
  names.filter((n) => [n, n.split(' ')[0]].some((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(body)));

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
    characters: mentioned(names, body),
  };
}

/** One more clip's block, for "Add another clip": with or without its "CLIP n — …" line. Its number is next if it has
 *  none (api.add_clip numbers it anyway). Characters are matched to the library's names. */
export function parseClip(text: string, characterNames: string[], next: number): ParsedClip {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((l) => CLIP_LINE.test(l));
  const end = start < 0 ? -1 : lines.findIndex((l, i) => i > start && CLIP_LINE.test(l));
  const block = start < 0 ? lines : lines.slice(start, end < 0 ? lines.length : end);
  const clip = readClip(block, characterNames, next);
  if (!clip.prompt) throw new Error("Paste the clip's script: its place line, action and dialogue");
  return clip;
}

export function parseScript(text: string): ParsedEpisode & { seriesTitle: string | null } {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const header = lines.find((l) => /EPISODE\s+\d+/i.test(l)) ?? '';
  const ep = /^(.*?)\s*[—–-]*\s*EPISODE\s+(\d+)\s*[:—–-]?\s*(.*)$/i.exec(header.trim());
  if (!ep) throw new Error('Could not find the "SERIES — EPISODE N: TITLE" header line');

  const clipStarts = lines.flatMap((l, i) => (CLIP_LINE.test(l) ? [i] : []));
  if (!clipStarts.length) throw new Error('No "CLIP 1 — …" blocks found');

  const castStart = lines.findIndex((l) => /^\s*CAST\b/i.test(l));
  const cast = castStart >= 0 ? parseCast(lines.slice(castStart + 1, clipStarts.find((s) => s > castStart))) : [];
  const castNames = cast.map((c) => c.name);

  const clips = clipStarts.map((start, i) => readClip(lines.slice(start, clipStarts[i + 1] ?? lines.length), castNames, i + 1));

  return {
    seriesTitle: ep[1].trim() ? titleCase(ep[1].trim()) : null,
    number: Number(ep[2]),
    title: titleCase(ep[3].trim() || `Episode ${ep[2]}`),
    script: text,
    cast,
    clips,
  };
}
