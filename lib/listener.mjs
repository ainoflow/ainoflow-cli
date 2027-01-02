// The listener of one agent, shared by watch and on: the lock that makes it the one reader of the agent's queue on
// this account, and the wait for events, which retries what may pass (a 5xx answer, a lost connection, 429) with
// growing pauses and ends only on a refusal (contract section 5.2). Nothing here prints a key or a message body.
import { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';
import { retryAfter } from './client.mjs';
import { fail, lockHolder, lockPath, refusal } from './keyfile.mjs';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The events file a run of on hands its handler, recognised so that send marks a refusal beside it and nowhere else.
export const EVENTS_DIR = 'ainoflow-on-';
export const refusedBeside = (file) => (file && basename(file) === 'events.json' && basename(dirname(file)).startsWith(EVENTS_DIR)
  && dirname(dirname(file)) === tmpdir() && existsSync(file) ? `${file}.refused` : null);

// Takes the lock of the agent's listener for this process, or stops with exit 4 when another live process holds it.
// Each beat keeps the lock fresh and ends this process when another took it over, so two listeners that took an
// abandoned lock at the same moment are one again within a beat. The lock goes when the process ends.
export function holdLock(label, agentId, shown, { beatMs = Number(process.env.AINOFLOW_WATCH_BEAT_MS) || 20_000 } = {}) {
  const lock = lockPath(label, agentId);
  let holder = -1;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 }); holder = 0; break; } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    holder = lockHolder(lock);
    if (holder) break;
    rmSync(lock, { force: true });
    holder = -1;
  }
  if (holder) {
    fail(holder > 0
      ? `Another session listens as ${shown} (process ${holder}). This session does not read the queue: look with ainoflow history.`
      : 'Could not take the listener lock.', 4);
  }
  const lost = (message) => { console.error(message); process.exit(4); };
  setInterval(() => {
    let now = null;
    try { now = readFileSync(lock, 'utf8'); } catch { /* gone */ }
    if (now === null) lost(`The listener lock of ${shown} was removed, so this listener ended. Start it again if it should still listen.`);
    if (now !== String(process.pid)) lost(`Another session took over listening as ${shown}. This one does not read the queue any more.`);
    const at = new Date();
    try { utimesSync(lock, at, at); } catch { /* gone between the read and the touch */ }
  }, beatMs).unref();
  process.on('exit', () => {
    try { if (readFileSync(lock, 'utf8') === String(process.pid)) rmSync(lock); } catch { /* already gone */ }
  });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(130));
  return lock;
}

// The events that wait for the agent, after at most `wait` seconds. What may pass is tried again with growing pauses
// until `until` (a time in ms); a refusal stops with exit 1. Returns null when the time ran out.
export async function waitEvents({ base, headers, wait, until = Infinity, limit = 50 }) {
  let failures = 0;
  for (;;) {
    let response;
    try {
      response = await fetch(`${base}/api/v1/messaging/events?wait=${wait}&limit=${limit}`, { headers, signal: AbortSignal.timeout((wait + 15) * 1000) });
    } catch { response = null; }
    if (response?.ok) return (await response.json()).items ?? [];
    if (response && response.status !== 429 && response.status < 500) fail(`Ainoflow refused the listener: ${await refusal(response)}`);
    const delay = response?.status === 429 ? retryAfter(response.headers.get('retry-after')) : Math.min(60_000, 2 ** Math.min(++failures, 6) * 1000);
    if (Date.now() + delay >= until) return null;
    await pause(delay);
  }
}
