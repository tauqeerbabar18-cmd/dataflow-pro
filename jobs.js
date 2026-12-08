import { all, get, run } from './db.js';
import { now } from './util.js';

const handlers = new Map();
export const registerJob = (type, fn, opts = {}) => handlers.set(type, { fn, opts });

/** Adds a background job. `dedupe` skips the insert if an identical pending job already exists. */
export function enqueue(type, payload = {}, { runAt = now(), maxAttempts = 5, dedupe = null } = {}) {
  if (dedupe && get("SELECT id FROM jobs WHERE dedupe_key=? AND status='pending'", dedupe)) return null;
  return run('INSERT INTO jobs (type,payload,run_at,max_attempts,dedupe_key,created_at) VALUES (?,?,?,?,?,?)', type, JSON.stringify(payload), runAt, maxAttempts, dedupe, now()).id;
}

const backoff = (type, attempts) => {
  const list = handlers.get(type)?.opts.backoff;
  return list ? list[Math.min(attempts - 1, list.length - 1)] : Math.min(30000 * 2 ** (attempts - 1), 3600000);
};

let busy = 0;
export async function tick() {
  run("UPDATE jobs SET status='pending', locked_at=NULL WHERE status='running' AND locked_at<?", now() - 10 * 60000);
  const due = all("SELECT id FROM jobs WHERE status='pending' AND run_at<=? ORDER BY run_at LIMIT 10", now());
  await Promise.all(due.map(async ({ id }) => {
    if (busy >= 5) return;
    if (run("UPDATE jobs SET status='running', locked_at=? WHERE id=? AND status='pending'", now(), id).changes !== 1) return;
    busy++;
    const job = get('SELECT * FROM jobs WHERE id=?', id);
    try {
      const h = handlers.get(job.type);
      if (!h) throw new Error(`No handler for job type ${job.type}`);
      await h.fn(JSON.parse(job.payload), job);
      run("UPDATE jobs SET status='done', locked_at=NULL, attempts=attempts+1 WHERE id=?", id);
    } catch (e) {
      const attempts = job.attempts + 1;
      const final = attempts >= job.max_attempts || e.permanent;
      run('UPDATE jobs SET status=?, attempts=?, run_at=?, locked_at=NULL, last_error=? WHERE id=?', final ? 'failed' : 'pending', attempts, now() + backoff(job.type, attempts), String(e.message).slice(0, 500), id);
      if (final) console.error(`[jobs] ${job.type}#${id} failed permanently: ${e.message}`);
    } finally { busy--; }
  }));
}

let timer, cleanTimer;
export function startWorker() {
  timer = setInterval(() => tick().catch((e) => console.error('[jobs] tick error', e)), 1000);
  cleanTimer = setInterval(() => run("DELETE FROM jobs WHERE status IN ('done','failed') AND created_at<?", now() - 7 * 86400000), 6 * 3600000);
  timer.unref(); cleanTimer.unref();
}
export const stopWorker = () => { clearInterval(timer); clearInterval(cleanTimer); };
