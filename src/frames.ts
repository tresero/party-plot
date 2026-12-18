// Pulls the last frame of a take so the next clip can start exactly where this one ended.
import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { MEDIA_DIR } from './paths.ts';

const run = promisify(execFile);

export async function lastFrame(videoPath: string): Promise<string> {
  const out = videoPath.replace(/\.mp4$/, '-last.png');
  const exists = await access(join(MEDIA_DIR, out)).then(() => true, () => false);
  if (!exists) {
    await run('ffmpeg', ['-v', 'error', '-sseof', '-0.1', '-i', join(MEDIA_DIR, videoPath), '-frames:v', '1', '-update', '1', '-y', join(MEDIA_DIR, out)]);
  }
  return out;
}
