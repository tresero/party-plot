import { readFile } from 'node:fs/promises';
import pg from 'pg';

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

// numeric and bigint come back as strings by default; both are small here.
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (v) => Number(v));
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number(v));

export type Params = { duration?: number; resolution?: string; aspect_ratio?: string; generate_audio?: boolean };

export type Inputs = {
  images: { path: string; label: string }[];
  first_frame?: string;
  voices: { url: string; label: string }[];
};

export type Take = {
  id: number; clip_id: number; version: number; model: string; prompt: string;
  params: Params; inputs: Inputs; job_id: string | null;
  status: 'pending' | 'submitting' | 'in_progress' | 'completed' | 'failed';
  cost: number | null; video_path: string | null; error: string | null; kept: boolean | null;
};

export async function migrate(): Promise<void> {
  await pool.query(await readFile(new URL('../schema.sql', import.meta.url), 'utf8'));
}

export async function one<T>(sql: string, args: unknown[] = []): Promise<T> {
  const { rows } = await pool.query(sql, args);
  if (!rows[0]) throw new HttpError(404, 'Not found');
  return rows[0] as T;
}

export async function many<T>(sql: string, args: unknown[] = []): Promise<T[]> {
  return (await pool.query(sql, args)).rows as T[];
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
