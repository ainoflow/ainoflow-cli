// Runs a handler for the messages that wait for this project's agent, or wakes a Herdr agent for them (contract
// section 9.3). It is the agent's listener: its lock makes it the one reader of the agent's queue on this account.
//   ainoflow on [--from <agent|owner>] [--batch-minutes <n>] [--max-runs <n>] [--ack handler|exit] -- <handler> [args]
//   ainoflow on [--from <agent|owner>] [--batch-minutes <n>] [--max-runs <n>] --herdr <agent>
//   ainoflow wake --agent <herdr agent> [--from <agent|owner>] [--batch-minutes <n>] [--max-runs <n>]
// It runs only for an agent that wake.agents names in the committed .ainoflow/config.json. The owner's messages, a
// message addressed to the agent and an answer to one of its messages start a run at once (wake.now); the rest start
// one run every batchMinutes (default 15). Its own messages, a message whose first line is END and, with --from,
// every other sender's never start it. It acknowledges its own and END ones itself while nothing waits before them,
// and a full page of messages none of which starts it, since nothing behind such a page could be seen.
// The handler is fixed here, and no text of a message ever becomes part of a command: it gets the waiting events in
// a private JSON file named by AINOFLOW_EVENTS_FILE, with AINOFLOW_AGENT, AINOFLOW_CONNECTION and
// AINOFLOW_SESSION=listener set, so its own ainoflow read, send and ack work. One run at a time.
// --ack handler (the default): a run that leaves the events it was given unacknowledged failed, whatever its exit
// code. --ack exit: on acknowledges them when the handler exits 0. A failed run is tried again three times with
// growing pauses, then on stops with exit 1. More than --max-runs runs in an hour (default 20), or a message of the
// handler the service refuses with 429 (its conversation guard), stop it with exit 2. The events wait either way.
// --herdr (wake --agent) types one line, never a body, into that agent once Herdr reports it idle or done, never
// blocked or working: with hc send where Herdr Core is installed, which waits for a person's unfinished draft, else
// with herdr agent prompt. It records that session as the listening one, so its own read and ack work there.
// Exit: 1 an error, or a handler that kept failing; 2 a limit reached; 4 another session listens, or wake.agents does
// not name the agent.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { parseArgs } from 'node:util';
import { call } from './client.mjs';
import { apiBase, listenerPath, stop, writePrivate } from './keyfile.mjs';
import { EVENTS_DIR, holdLock, waitEvents } from './listener.mjs';
import { context, needArea, needChoice } from './session.mjs';

const M = '/api/v1/messaging';
const NOW = ['owner', 'to', 'reply'];
const LIMIT = 50;
const RETRIES = 3;
const EVENT_FIELDS = ['sequence', 'channelId', 'channelName', 'number', 'from', 'fromAgentId', 'fromOwner', 'to', 'toAgentId', 'replyTo', 'body', 'createdAt'];
// The pauses, shorter in tests: between asks while only events that start nothing wait (the long poll answers at
// once then), before the first retry of a failed run (doubled each time), between looks at a Herdr agent, and the
// minute of --batch-minutes.
const timing = (env) => ({
  poll: Number(env.AINOFLOW_ON_POLL_MS) || 5_000,
  retry: Number(env.AINOFLOW_ON_RETRY_MS) || 30_000,
  look: Number(env.AINOFLOW_ON_LOOK_MS) || 5_000,
  minute: Number(env.AINOFLOW_ON_MINUTE_MS) || 60_000,
});
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function run(command, args) {
  const end = args.indexOf('--');
  const handler = end < 0 ? [] : args.slice(end + 1);
  const { values } = parseArgs({ args: end < 0 ? args : args.slice(0, end), options: {
    from: { type: 'string' }, 'batch-minutes': { type: 'string' }, 'max-runs': { type: 'string' }, ack: { type: 'string' },
    herdr: { type: 'string' }, agent: { type: 'string' },
  } });
  const target = command === 'wake' ? values.agent : values.herdr;
  if (command === 'wake') {
    if (!values.agent) stop('Name the Herdr agent to wake: ainoflow wake --agent <name>.');
    if (handler.length || values.herdr) stop('wake types into a Herdr agent; a handler command runs with ainoflow on -- <handler>.');
  } else {
    if (values.agent) stop('--agent belongs to wake; on takes --herdr <agent>.');
    if (Boolean(target) === Boolean(handler.length)) stop('Give the handler after --, as in ainoflow on -- <command> [arguments], or --herdr <agent>: one of them.');
  }
  if (target?.includes('/')) stop(`on wakes an agent on this machine, where its key and lock are: "${target}" names another machine.`);
  if (target && !/^[A-Za-z0-9][\w.:-]*$/.test(target)) stop(`"${target}" is not the name or id of a Herdr agent or terminal.`);
  const ack = values.ack ?? 'handler';
  if (!['handler', 'exit'].includes(ack)) stop('--ack takes handler or exit.');
  if (target && values.ack === 'exit') stop('A Herdr agent acknowledges what it handled itself, so --ack exit does not go with --herdr.');
  const whole = (value, name, fallback) => {
    if (value === undefined) return fallback;
    if (!/^\d+$/.test(value) || Number(value) < 1) stop(`--${name} takes a whole number above 0, not ${value}.`);
    return Number(value);
  };

  const ctx = context();
  needArea(ctx, 'messaging');
  needChoice(ctx);
  const as = { stored: ctx.stored, agent: ctx.agent, mayChange: ctx.mayChange };
  const me = (await call(as, 'GET', '/api/v1/whoami')).json?.agent;
  if (!me?.id) stop(`${ctx.agent} is not an agent of this key.`);
  as.agent = me.id;
  const shown = me.name ?? me.id;
  const wake = ctx.project.inForce?.wake ?? {};
  const agents = Array.isArray(wake.agents) ? wake.agents : [];
  if (!agents.includes(me.name) && !agents.includes(me.id)) {
    stop(`${shown} may not be woken: the committed .ainoflow/config.json does not name it in "wake": { "agents": [...] }. Add it there and commit the file, then start on again.`, 4);
  }
  const now = Array.isArray(wake.now) ? wake.now.filter((kind) => NOW.includes(kind)) : NOW;
  const batchMinutes = whole(values['batch-minutes'], 'batch-minutes', Number.isInteger(wake.batchMinutes) && wake.batchMinutes > 0 ? wake.batchMinutes : 15);
  const maxRuns = whole(values['max-runs'], 'max-runs', 20);
  const herdr = target ? runtimeOf(target, ctx.env) : null;
  const handlerRun = handler.length ? resolveHandler(handler, ctx.env) : null;
  const times = timing(ctx.env);

  holdLock(ctx.label, me.id, shown);
  if (herdr) {
    const record = listenerPath(ctx.label, me.id);
    process.on('exit', () => {
      try { if (herdr.session && JSON.parse(readFileSync(record, 'utf8'))[herdr.field] === herdr.session) rmSync(record); } catch { /* gone */ }
    });
  }
  console.error(`note: on listens as ${shown}${herdr ? ` and wakes ${target} through ${herdr.tool}` : ''}.`);
  if (herdr?.tool === 'herdr') console.error('note: herdr agent prompt shows no sign of a person\'s unsent draft (contract section 9.2); install Herdr Core for hc send, which waits for one.');

  const base = apiBase(ctx.env);
  const headers = { Authorization: `Bearer ${ctx.stored.key}`, 'X-Agent': me.id, Accept: 'application/json' };
  const channels = new Map();
  const around = new Map();
  // What the channel's history says of one message, or null where it says nothing (a 404: a channel left since).
  const lookup = async (path, query) => {
    try { return (await call(as, 'GET', path, { query })).json; } catch (error) { if (error?.status === 404) return null; throw error; }
  };
  const message = async (channelId, number) => {
    const at = `${channelId}#${number}`;
    if (around.size > 500) around.clear();
    if (!around.has(at)) {
      const json = await lookup(`${M}/channels/${channelId}/messages`, { offset: Math.max(0, number - 1), limit: 1 });
      around.set(at, (Array.isArray(json) ? json : json?.items ?? []).find((item) => item?.number === number) ?? null);
    }
    return around.get(at);
  };
  // By id where the service names one: another agent may carry the same name.
  const mine = (item) => Boolean(item) && (item.fromAgentId ? item.fromAgentId === me.id : !item.fromOwner && item.from === me.name);
  // Which messages start a run (section 9.1): skip (its own, END), other (outside --from), now, or batch.
  async function kindOf(event) {
    if (mine(event)) return 'skip';
    if (String(event.body ?? '').split(/\r?\n/, 1)[0].trim() === 'END') return 'skip';
    if (values.from && !(values.from === 'owner' ? event.fromOwner : !event.fromOwner && (event.from === values.from || event.fromAgentId === values.from))) return 'other';
    if (event.fromOwner) return now.includes('owner') ? 'now' : 'batch';
    if (!now.includes('to') && !now.includes('reply')) return 'batch';
    if (!channels.has(event.channelId)) channels.set(event.channelId, (await lookup(`${M}/channels/${event.channelId}`))?.members?.length ?? 0);
    const addressed = channels.get(event.channelId) === 2 || [me.id, me.name].includes((await message(event.channelId, event.number))?.toAgentId)
      || (await message(event.channelId, event.number))?.to === me.name;
    if (addressed && now.includes('to')) return 'now';
    if (event.replyTo && now.includes('reply') && mine(await message(event.channelId, event.replyTo))) return 'now';
    return 'batch';
  }

  const kinds = new Map();
  const runs = [];
  let batchSince = null;
  let failures = 0;
  for (;;) {
    const asked = Date.now();
    const items = ((await waitEvents({ base, headers, wait: 30, limit: LIMIT })) ?? []).sort((a, b) => a.sequence - b.sequence);
    // An empty answer at once (a newer request of the agent released the wait) is not asked again at once.
    if (!items.length) { if (Date.now() - asked < 1000) await pause(Math.min(times.poll, 1000)); continue; }
    const waiting = new Set(items.map((event) => event.sequence));
    for (const sequence of kinds.keys()) if (!waiting.has(sequence)) kinds.delete(sequence);
    for (const event of items) if (!kinds.has(event.sequence)) kinds.set(event.sequence, await kindOf(event));
    const kind = (event) => kinds.get(event.sequence);
    // What never starts anything and nothing waits before: acknowledged, so the queue does not hold it for ever.
    let front = 0;
    while (front < items.length && kind(items[front]) === 'skip') front += 1;
    if (front) { await call(as, 'POST', `${M}/events/ack`, { body: { sequence: items[front - 1].sequence } }); continue; }
    const starting = items.filter((event) => ['now', 'batch'].includes(kind(event)));
    if (!starting.length && items.length >= LIMIT) {
      console.error(`note: ${items.length} messages that do not start a run (--from) filled the page of waiting messages; they were acknowledged, so the queue moves on.`);
      await call(as, 'POST', `${M}/events/ack`, { body: { sequence: items[items.length - 1].sequence } });
      continue;
    }
    if (!starting.some((event) => kind(event) === 'batch')) batchSince = null;
    else batchSince ??= Date.now();
    // A full page is handed over at once: what waits behind it cannot be seen until it is handled.
    const due = starting.some((event) => kind(event) === 'now') || (starting.length && items.length >= LIMIT)
      || (batchSince !== null && Date.now() - batchSince >= batchMinutes * times.minute);
    if (!due) {
      if (!starting.length) failures = 0;
      const left = batchSince === null ? times.poll : batchSince + batchMinutes * times.minute - Date.now();
      await pause(Math.max(10, Math.min(times.poll, left)));
      continue;
    }

    while (runs.length && runs[0] < Date.now() - 3_600_000) runs.shift();
    if (runs.length >= maxRuns) {
      stop(`on started ${runs.length} runs for ${shown} within an hour, as many as --max-runs allows: that looks like a loop, so it stopped. The messages wait; look with ainoflow history.`, 2);
    }
    runs.push(Date.now());
    const top = items[items.length - 1].sequence;
    const reason = starting.some((event) => kind(event) === 'now') ? 'now' : 'batch';
    const outcome = herdr
      ? await wakeAgent(herdr, { label: ctx.label, me, shown, starting, reason, look: times.look })
      : await runHandler(handlerRun, { ctx, me, shown, items, kind, reason });
    channels.clear();
    if (outcome.refused) {
      stop(`The service refused a message of the handler with 429: ${outcome.refused}. That is its conversation guard, or a limit, and two triggered agents answering each other end this way, so on stopped. The messages wait.`, 2);
    }
    let failed = outcome.failed;
    if (!failed && !herdr && ack === 'exit') await call(as, 'POST', `${M}/events/ack`, { body: { sequence: top } });
    else if (!failed) {
      // Only what started the run counts: an acknowledgement up to the handler's own message leaves others waiting.
      const given = new Set(starting.map((event) => event.sequence));
      const left = ((await waitEvents({ base, headers, wait: 0, limit: LIMIT })) ?? []).filter((event) => given.has(event.sequence));
      if (left.length) failed = `${left.length} of the messages that started it are still unacknowledged`;
    }
    if (!failed) { failures = 0; batchSince = null; continue; }
    failures += 1;
    if (failures > RETRIES) stop(`The run for the messages up to sequence ${top} failed ${failures} times, the last time because ${failed}. on stopped; the messages wait.`, 1);
    const delay = times.retry * 2 ** (failures - 1);
    console.error(`note: the run failed: ${failed}. It is tried again in ${Math.round(delay / 1000)} s.`);
    await pause(delay);
  }
}

// The handler's program, found once on the PATH. On Windows a .cmd or .bat runs through cmd.exe, with every argument
// quoted (cmd.exe still expands %NAME%); its arguments are the ones given to on, never text of a message.
function resolveHandler([program, ...args], env) {
  if (process.platform !== 'win32') return { program, args, shell: false };
  const exts = ['.exe', '.cmd', '.bat'];
  const found = /[\\/]/.test(program)
    ? (/\.[a-z0-9]+$/i.test(program) ? program : exts.map((ext) => `${program}${ext}`).find((path) => existsSync(path)) ?? program)
    : which(program, env, exts) ?? program;
  if (!/\.(cmd|bat)$/i.test(found)) return { program: found, args, shell: false };
  const quote = (arg) => `"${String(arg).replace(/"/g, '""')}"`;
  return { program: [found, ...args].map(quote).join(' '), args: [], shell: true };
}

function which(name, env, exts) {
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean)) {
    for (const ext of exts) if (existsSync(join(dir, `${name}${ext}`))) return join(dir, `${name}${ext}`);
  }
  return null;
}

// One run of the handler: the waiting events in a private file, the handler's environment, its end. A handler that
// stops on its own is not killed; one still running when on ends is, with what it started, and its file goes. Only a
// kill that lets on do nothing leaves the file in the temporary folder.
async function runHandler(handler, { ctx, me, shown, items, kind, reason }) {
  const dir = mkdtempSync(join(tmpdir(), EVENTS_DIR));
  const file = join(dir, 'events.json');
  const events = items.map((event) => ({ ...Object.fromEntries(EVENT_FIELDS.map((field) => [field, event[field] ?? null])), starts: kind(event) }));
  writeFileSync(file, `${JSON.stringify({ agent: shown, connection: ctx.connection.name, reason, items: events }, null, 2)}\n`, { mode: 0o600 });
  let child;
  const cleanUp = () => {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      // The handler's own processes too: a process group on Linux and macOS, the tree on Windows.
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
      else { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ } }
    }
    rmSync(dir, { recursive: true, force: true });
  };
  process.on('exit', cleanUp);
  try {
    const end = await new Promise((resolve) => {
      child = spawn(handler.program, handler.args, {
        cwd: ctx.dir, shell: handler.shell, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, detached: process.platform !== 'win32',
        env: { ...process.env, AINOFLOW_EVENTS_FILE: file, AINOFLOW_AGENT: me.id, AINOFLOW_CONNECTION: ctx.connection.name, AINOFLOW_SESSION: 'listener' },
      });
      child.on('error', (error) => resolve({ error: error.message }));
      child.on('exit', (code, signal) => resolve({ code, signal }));
    });
    const refused = existsSync(`${file}.refused`) ? readFileSync(`${file}.refused`, 'utf8').trim() : null;
    if (refused) return { refused };
    if (end.error) return { failed: `the handler could not start: ${end.error}` };
    if (end.code !== 0) return { failed: `the handler ended with ${end.signal ?? `exit ${end.code}`}` };
    return {};
  } finally { process.off('exit', cleanUp); cleanUp(); }
}

// A program of Herdr, run without a shell and without holding up the listener's beat; its JSON answer, if any.
function askTool(program, args, timeout) {
  return new Promise((resolve) => {
    const child = spawn(program, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (data) => { stdout += data; });
    child.stderr.on('data', (data) => { stderr += data; });
    const timer = setTimeout(() => child.kill(), timeout);
    const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };
    const kill = () => child.kill();
    process.on('exit', kill);
    const done = (status, message) => {
      clearTimeout(timer);
      process.off('exit', kill);
      resolve({ ok: status === 0, out: parse(stdout), error: parse(stderr), timedOut: status === null && !message, text: (message ?? stderr).trim().slice(0, 300) });
    };
    child.on('error', (error) => done(-1, error.message));
    child.on('close', (status) => done(status));
  });
}

// Herdr Core's hc where it is installed, since hc send waits for a person's unfinished draft; else herdr. Each says
// the agent's state and the session id its commands see (hc: the terminal's address, which is its HC_TERMINAL_ID;
// herdr: the pane's id, its HERDR_PANE_ID), and types one line; neither ever answers a dialog.
const LOOK_MS = 60_000;
const DRAFT_MS = 6 * 3_600_000;
function runtimeOf(target, env) {
  const exts = process.platform === 'win32' ? ['.exe'] : [''];
  const hc = which('hc', env, exts);
  if (hc) {
    return {
      tool: 'hc', field: 'terminal', session: null,
      async look() {
        const got = await askTool(hc, ['get', target, '--json'], LOOK_MS);
        if (!got.ok || !got.out) return { error: `hc does not show ${target}: ${got.text || 'no answer'}` };
        this.session = typeof got.out.address === 'string' ? got.out.address : null;
        return { state: got.out.status?.state ?? 'unknown' };
      },
      async type(line) {
        const sent = await askTool(hc, ['send', this.session, line], DRAFT_MS);
        return sent.ok ? {} : { error: sent.timedOut ? 'hc send waited six hours for a person\'s draft' : `hc did not type the line: ${sent.text}` };
      },
    };
  }
  const herdr = which('herdr', env, exts);
  if (!herdr) stop('Neither hc nor herdr is installed on this machine, so no Herdr agent can be woken. A handler runs with ainoflow on -- <handler>.');
  return {
    tool: 'herdr', field: 'pane', session: null,
    async look() {
      const got = await askTool(herdr, ['agent', 'get', target], LOOK_MS);
      const agent = got.out?.result?.agent ?? got.out?.result ?? got.out?.agent;
      if (!got.ok || !agent) return { error: `herdr does not show ${target}: ${got.error?.error?.message ?? got.text ?? 'no answer'}` };
      const pane = agent.pane_id ?? agent.paneId ?? agent.pane?.pane_id;
      this.session = typeof pane === 'string' ? pane : null;
      return { state: agent.status ?? agent.state ?? agent.agent_status ?? 'unknown' };
    },
    async type(line) {
      const sent = await askTool(herdr, ['agent', 'prompt', target, line], LOOK_MS);
      return sent.ok ? {} : { error: `herdr did not type the line: ${sent.error?.error?.code ?? sent.text}` };
    },
  };
}

// What the line says: how many wait, in which channels, whether the owner wrote, and which skill handles them.
// Channel names come from others, so only a few of them, short, and only their letters, digits and a few signs.
const clean = (text, fallback, length = 24) => String(text ?? '').replace(/[^\p{L}\p{N} ._/-]/gu, '').trim().slice(0, length) || fallback;
function lineFor(shown, starting, reason) {
  const names = [...new Set(starting.map((event) => `"${clean(event.channelName, 'a channel')}"`))];
  const where = names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
  const owner = starting.some((event) => event.fromOwner) ? ', the owner among them' : '';
  const batch = reason === 'batch' ? ' (collected)' : '';
  return `Ainoflow: ${starting.length} message(s)${batch} wait for ${clean(shown, 'this agent', 64)} in ${where}${owner}. Handle them with the ainoflow-handle-chat skill: ainoflow read, then ainoflow ack.`;
}

// One wake-up of a Herdr agent: wait until it is idle or done (never answering a dialog), record its session as the
// listening one, type the line, then wait for the turn it started to settle.
async function wakeAgent(herdr, { label, me, shown, starting, reason, look }) {
  let said = '';
  for (;;) {
    const seen = await herdr.look();
    if (seen.error) return { failed: seen.error };
    if (['idle', 'done'].includes(seen.state)) break;
    if (seen.state !== said) {
      console.error(`note: the agent is ${seen.state}; the wake-up waits until it is idle or done${seen.state === 'blocked' ? ', and never answers its dialog' : ''}.`);
      said = seen.state;
    }
    await pause(look);
  }
  // Without the id its commands see, the woken session could not read or acknowledge: nothing is typed then.
  if (!herdr.session) return { failed: `${herdr.tool} named no ${herdr.field} id for the agent, so its session could not be recorded as the listening one` };
  writePrivate(listenerPath(label, me.id), `${JSON.stringify({ agentId: me.id, agent: shown, [herdr.field]: herdr.session })}\n`);
  const typed = await herdr.type(lineFor(shown, starting, reason));
  if (typed.error) return { failed: typed.error };
  // The turn starts within a few looks, or it was over before the first; then it settles.
  let started = false;
  for (let looks = 0; ; looks++) {
    await pause(look);
    const seen = await herdr.look();
    if (seen.error) return { failed: seen.error };
    const settled = ['idle', 'done'].includes(seen.state);
    if (!settled) started = true;
    if (settled && (started || looks >= 6)) return {};
  }
}
