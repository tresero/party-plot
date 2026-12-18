import { createServer } from 'node:http';
import { HttpError, migrate } from './db.ts';
import { dispatch, json, sendFile } from './http.ts';
import { MEDIA_DIR, PUBLIC_DIR } from './paths.ts';
import { clipRoutes } from './routes/clips.ts';
import { libraryRoutes } from './routes/library.ts';
import { seriesRoutes } from './routes/series.ts';
import { startWorker } from './worker.ts';

const routes = [...seriesRoutes, ...libraryRoutes, ...clipRoutes];

await migrate();
await startWorker();

const port = Number(process.env.PORT ?? 4400);
createServer(async (req, res) => {
  try {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (req.method === 'GET' && path.startsWith('/media/')) return await sendFile(req, res, MEDIA_DIR, path.slice(7));
    if (await dispatch(routes, req, res)) return;
    if (req.method === 'GET' && !path.startsWith('/api/')) return await sendFile(req, res, PUBLIC_DIR, path === '/' ? 'index.html' : path.slice(1));
    json(res, 404, { error: 'Not found' });
  } catch (err) {
    if (!(err instanceof HttpError)) console.error(err);
    if (!res.headersSent) json(res, err instanceof HttpError ? err.status : 400, { error: err instanceof Error ? err.message : String(err) });
  }
}).listen(port, '127.0.0.1', () => console.log(`Party Plot on http://127.0.0.1:${port}`));
