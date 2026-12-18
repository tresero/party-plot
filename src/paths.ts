import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Everything generated lands under data/media, laid out for dragging into Resolve:
//   <series>/E02/E02-C03-v4-alibaba-happywan.mp4
//   <series>/library/character-marta-1a2b3c4d.png
export const MEDIA_DIR = fileURLToPath(new URL('../data/media/', import.meta.url));
export const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
mkdirSync(MEDIA_DIR, { recursive: true });

export const slug = (s: string): string =>
  s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'untitled';

export const pad = (n: number): string => String(n).padStart(2, '0');

export const seriesDir = (s: { id: string | number; title: string }): string => `${slug(s.title)}-${s.id}`;
