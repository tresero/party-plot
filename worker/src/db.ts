// The worker's connection: role partyplot_worker, which row security lets see every workspace.
// Production: PARTYPLOT_DB=postgres:///partyplot?host=/var/run/postgresql (peer auth as the partyplot_worker user).
import pg from 'pg';

pg.types.setTypeParser(pg.types.builtins.NUMERIC, (v) => Number(v));
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number(v));

export const pool = new pg.Pool({
  connectionString: process.env.PARTYPLOT_DB ?? 'postgres://partyplot_worker:dev@127.0.0.1:5434/partyplot',
  max: 4,
});

export async function many<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await pool.query<T>(sql, params)).rows;
}

export async function one<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await pool.query<T>(sql, params)).rows[0];
}

export const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
