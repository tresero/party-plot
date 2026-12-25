// Party Plot's worker. Wakes when the admin queues work (NOTIFY partyplot_work) and every 15 seconds to follow
// running takes, look up costs OpenRouter's answers left out and remove files nothing uses any more; refreshes OpenRouter's model lists hourly. It only ever
// sends what a person queued.
//   PARTYPLOT_DB          Postgres as partyplot_worker (see db.ts)
// Each workspace pays with its own OpenRouter key, set under Settings; the worker has none of its own.
import pg from 'pg';
import { fillMissingCosts } from './costs.ts';
import { message, pool } from './db.ts';
import { recoverInterruptedImages, runImageJobs } from './images.ts';
import { refreshModels } from './models.ts';
import { removeUnusedFiles } from './storage.ts';
import { pollInProgress, recoverInterrupted, submitPending } from './takes.ts';

const TICK_MS = 15_000;
const MODELS_MS = 3_600_000;

let busy = false;
let again = false;
async function work(): Promise<void> {
  if (busy) {
    again = true;
    return;
  }
  busy = true;
  try {
    do {
      again = false;
      await submitPending();
      await runImageJobs();
      await pollInProgress();
      await fillMissingCosts();
      await removeUnusedFiles();
    } while (again);
  } catch (err) {
    console.error(`work round failed: ${message(err)}`);
  } finally {
    busy = false;
  }
}

async function listen(): Promise<void> {
  const client = new pg.Client({ connectionString: pool.options.connectionString });
  client.on('error', (err) => {
    console.error(`listener lost: ${message(err)}; reconnecting`);
    setTimeout(() => void listen(), 5_000);
  });
  await client.connect();
  client.on('notification', () => void work());
  await client.query('LISTEN partyplot_work');
}

async function models(): Promise<void> {
  try {
    await refreshModels();
  } catch (err) {
    console.error(`model lists not refreshed: ${message(err)}`);
  }
}

await recoverInterrupted();
await recoverInterruptedImages();
await models();
await listen();
setInterval(() => void work(), TICK_MS);
setInterval(() => void models(), MODELS_MS);
console.log('Party Plot worker running');
void work();
