import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { key, world } from './world.fixture.mjs';

const cli = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'cli.mjs');
const CHANNEL = '3f2b6c1e-0000-4000-8000-000000000001';
const fast = { AINOFLOW_ON_POLL_MS: '20', AINOFLOW_ON_RETRY_MS: '20', AINOFLOW_ON_LOOK_MS: '20', AINOFLOW_ON_MINUTE_MS: '300' };
const woken = { version: 2, label: 'demo', wake: { agents: ['demo/root'] } };

const event = (sequence, extra = {}) => ({ sequence, channelId: CHANNEL, channelName: 'Team', number: sequence, from: 'other/root', fromAgentId: 'agent-9', fromOwner: false, to: 'demo/root', body: `message ${sequence}`, ...extra });

// A stand-in messaging service: a queue the agent acknowledges, a channel of `members`, and the history that says
// whom each message was addressed to. `arrive` adds events once a sequence is acknowledged.
function messaging({ events, members = 3, addressed = [], mine = [], arrive = {}, send = [201, { number: 99 }] }) {
  const queue = [...events];
  let acked = 0;
  return {
    acked: () => acked,
    answer(req, body) {
      const url = new URL(req.url, 'http://stand-in');
      if (url.pathname === '/api/v1/whoami') return [200, { agent: { id: 'agent-1', name: 'demo/root' } }];
      if (url.pathname === '/api/v1/messaging/events') return [200, { items: queue.filter((item) => item.sequence > acked) }];
      if (url.pathname === '/api/v1/messaging/events/ack') {
        acked = Math.max(acked, JSON.parse(body).sequence);
        for (const [after, more] of Object.entries(arrive)) if (acked >= Number(after)) { queue.push(...more); delete arrive[after]; }
        return [200, { sequence: acked }];
      }
      if (url.pathname === `/api/v1/messaging/channels/${CHANNEL}`) return [200, { id: CHANNEL, name: 'Team', members: Array.from({ length: members }, (_, i) => ({ name: `member-${i}` })) }];
      if (url.pathname === `/api/v1/messaging/channels/${CHANNEL}/messages`) {
        const number = Number(url.searchParams.get('offset')) + 1;
        return [200, { items: [{ number, to: addressed.includes(number) ? 'demo/root' : null, from: mine.includes(number) ? 'demo/root' : 'other/root', fromAgentId: mine.includes(number) ? 'agent-1' : 'agent-9' }] }];
      }
      if (url.pathname === '/api/v1/messaging/messages') return send;
      return [404, { title: 'Not found' }];
    },
  };
}

// A handler: copies the events file and the environment it got, then acknowledges (ack) or sends (send), or not.
function handler(w, then = 'ack') {
  const file = w.file('handler.mjs', `
import { appendFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const events = JSON.parse(readFileSync(process.env.AINOFLOW_EVENTS_FILE, 'utf8'));
appendFileSync(${JSON.stringify(join(w.dir, 'runs.jsonl'))}, JSON.stringify({ events, argv: process.argv.slice(2), file: process.env.AINOFLOW_EVENTS_FILE,
  agent: process.env.AINOFLOW_AGENT, connection: process.env.AINOFLOW_CONNECTION, session: process.env.AINOFLOW_SESSION }) + '\\n');
const started = events.items.filter((item) => ['now', 'batch'].includes(item.starts));
const top = Math.max(...(${JSON.stringify(then)} === 'ack-started' ? started : events.items).map((item) => item.sequence));
if (${JSON.stringify(then)}.startsWith('ack')) process.exit(spawnSync(process.execPath, [${JSON.stringify(cli)}, 'ack', String(top)], { stdio: 'inherit' }).status);
if (${JSON.stringify(then)} === 'send') process.exit(spawnSync(process.execPath, [${JSON.stringify(cli)}, 'send', ${JSON.stringify(CHANNEL)}, '--body', '-'], { input: 'Thanks', stdio: ['pipe', 'inherit', 'inherit'] }).status);
`);
  return [process.execPath, file, 'fixed-argument'];
}
const runsOf = (w) => (existsSync(join(w.dir, 'runs.jsonl')) ? readFileSync(join(w.dir, 'runs.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);

test('on runs only for an agent wake.agents names, and refuses a wrong call before it listens', async () => {
  const service = messaging({ events: [event(1, { fromOwner: true, from: null })] });
  const w = await world({ answer: service.answer });
  try {
    const result = await w.run(['on', '--', process.execPath, '-e', '0']);
    assert.equal(result.status, 4);
    assert.match(result.stderr, /demo\/root may not be woken: the committed \.ainoflow\/config\.json does not name it in "wake"/);
    assert.equal(w.seen.filter((request) => request.url.startsWith('/api/v1/messaging/events')).length, 0);
    assert.match((await w.run(['on'])).stderr, /Give the handler after --/);
    assert.match((await w.run(['on', '--herdr', 'a1', '--', 'x'])).stderr, /one of them/);
    assert.match((await w.run(['on', '--ack', 'never', '--', 'x'])).stderr, /--ack takes handler or exit/);
    assert.match((await w.run(['wake'])).stderr, /wake --agent <name>/);
    const flag = await w.run(['wake', '--agent=--force'], { PATH: '' });
    assert.notEqual(flag.status, 0);
    assert.match(flag.stderr, /"--force" is not the name or id of a Herdr agent or terminal/);
    assert.match((await w.run(['wake', '--agent', 'box/t7'])).stderr, /"box\/t7" names another machine/);
  } finally { w.done(); }
});

test('the owner\'s message starts the handler at once with the events in a private file, and the runs limit stops a loop', async () => {
  const service = messaging({ events: [event(1, { fromOwner: true, from: null })], arrive: { 1: [event(2, { fromOwner: true, from: null })] } });
  const w = await world({ config: woken, answer: service.answer });
  try {
    const result = await w.run(['on', '--max-runs', '1', '--', ...handler(w)], fast);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /on started 1 runs for demo\/root within an hour, as many as --max-runs allows: that looks like a loop/);
    const [first, ...more] = runsOf(w);
    assert.equal(more.length, 0);
    assert.deepEqual(first.argv, ['fixed-argument'], 'no text of a message is part of the command');
    assert.deepEqual([first.agent, first.connection, first.session], ['agent-1', 'main', 'listener']);
    assert.equal(first.events.reason, 'now');
    assert.deepEqual(first.events.items.map((item) => [item.sequence, item.body, item.starts]), [[1, 'message 1', 'now']]);
    assert.equal(existsSync(first.file), false, 'the events file goes after the run');
    assert.equal(service.acked(), 1, 'the handler acknowledged as the listening session');
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(key));
  } finally { w.done(); }
});

test('its own messages and END are acknowledged without a run; the rest wait for the batch, addressed ones start at once', async () => {
  const service = messaging({
    // 3 carries the agent's name but another agent's id: not its own.
    events: [event(1, { from: 'demo/root', fromAgentId: 'agent-1' }), event(2, { body: 'END\nthanks' }), event(3, { from: 'demo/root' })],
    arrive: { 3: [event(4), event(5, { replyTo: 4 }), event(6)], 6: [event(7, { fromOwner: true, from: null })] },
    addressed: [6], mine: [4],
  });
  const w = await world({ config: woken, answer: service.answer });
  try {
    const result = await w.run(['on', '--batch-minutes', '1', '--max-runs', '2', '--', ...handler(w)], fast);
    assert.equal(result.status, 2, result.stderr);
    const acks = w.seen.filter((request) => request.url === '/api/v1/messaging/events/ack').map((request) => JSON.parse(request.body).sequence);
    assert.equal(acks[0], 2, 'on acknowledged its own message and the END one itself');
    const [batch, addressed] = runsOf(w);
    assert.equal(batch.events.reason, 'batch');
    assert.deepEqual(batch.events.items.map((item) => [item.sequence, item.starts]), [[3, 'batch']]);
    assert.equal(addressed.events.reason, 'now');
    assert.deepEqual(addressed.events.items.map((item) => [item.sequence, item.starts]), [[4, 'batch'], [5, 'now'], [6, 'now']], 'an answer to its message and one addressed to it start at once');
  } finally { w.done(); }
});

test('--from narrows who starts it, and in a channel of two every message counts as addressed', async () => {
  const service = messaging({ events: [event(1), event(2, { from: 'lead/root', fromAgentId: 'agent-7' })], members: 2 });
  const w = await world({ config: woken, answer: service.answer });
  try {
    const result = await w.run(['on', '--from', 'lead/root', '--max-runs', '1', '--', ...handler(w, 'none')], fast);
    const [run] = runsOf(w);
    assert.deepEqual(run.events.items.map((item) => [item.sequence, item.starts]), [[1, 'other'], [2, 'now']]);
    assert.notEqual(result.status, 0);
  } finally { w.done(); }
});

test('with --from, what others wrote behind the started message does not fail the run, and a full page of it is acknowledged', async () => {
  const lead = { from: 'lead/root', fromAgentId: 'agent-7' };
  const service = messaging({ events: [event(1, lead), event(2)], members: 2, arrive: { 1: [event(3, lead)] } });
  const w = await world({ config: woken, answer: service.answer });
  try {
    const result = await w.run(['on', '--from', 'lead/root', '--max-runs', '1', '--', ...handler(w, 'ack-started')], fast);
    assert.equal(result.status, 2, result.stderr);
    assert.doesNotMatch(result.stderr, /the run failed/);
  } finally { w.done(); }
  const others = Array.from({ length: 50 }, (_, i) => event(i + 1));
  const full = messaging({ events: others, members: 2, arrive: { 50: [event(51, lead)], 51: [event(52, lead)] } });
  const f = await world({ config: woken, answer: full.answer });
  try {
    const result = await f.run(['on', '--from', 'lead/root', '--max-runs', '1', '--', ...handler(f)], fast);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /50 messages that do not start a run \(--from\) filled the page of waiting messages; they were acknowledged/);
    assert.deepEqual(runsOf(f)[0].events.items.map((item) => item.sequence), [51]);
  } finally { f.done(); }
});

test('with --ack handler a run that leaves its events unacknowledged failed whatever its exit code; with --ack exit on acknowledges', async () => {
  const service = messaging({ events: [event(1, { fromOwner: true, from: null })] });
  const w = await world({ config: woken, answer: service.answer });
  try {
    const result = await w.run(['on', '--', ...handler(w, 'none')], fast);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /failed 4 times, the last time because 1 of the messages that started it are still unacknowledged\. on stopped; the messages wait/);
    assert.equal(runsOf(w).length, 4, 'tried again three times');
    assert.equal(service.acked(), 0);
  } finally { w.done(); }
  const exit = messaging({ events: [event(1, { fromOwner: true, from: null })], arrive: { 1: [event(2, { fromOwner: true, from: null })] } });
  const x = await world({ config: woken, answer: exit.answer });
  try {
    const result = await x.run(['on', '--ack', 'exit', '--max-runs', '1', '--', ...handler(x, 'none')], fast);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(exit.acked(), 1, 'on acknowledged what the handler got once it exited 0');
    const failing = await x.run(['on', '--ack', 'exit', '--', process.execPath, '-e', 'process.exit(3)'], fast);
    assert.match(failing.stderr, /the last time because the handler ended with exit 3/);
  } finally { x.done(); }
});

test('a message of the handler the service refuses with 429 stops on as a loop', async () => {
  const service = messaging({ events: [event(1, { fromOwner: true, from: null })], send: [429, { title: 'Conversation limit reached' }] });
  const w = await world({ config: woken, answer: service.answer });
  try {
    const result = await w.run(['on', '--', ...handler(w, 'send')], fast);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /The service refused a message of the handler with 429: .*Conversation limit reached.*conversation guard/);
    assert.equal(runsOf(w).length, 1);
  } finally { w.done(); }
});

// A stand-in for Herdr Core's hc: get prints the next state of a list (the last one stays), send records the line
// and acknowledges as the woken terminal would, with only HC_TERMINAL_ID to say it is the listening session.
function fakeHc(w, states, { address = 't7' } = {}) {
  const bin = join(w.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(w.dir, 'states.txt'), states.join('\n'));
  const script = w.file('hc.mjs', `
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const [command, terminal, text] = process.argv.slice(2);
const statesFile = ${JSON.stringify(join(w.dir, 'states.txt'))};
if (command === 'get') {
  const states = readFileSync(statesFile, 'utf8').split('\\n');
  if (states.length > 1) writeFileSync(statesFile, states.slice(1).join('\\n'));
  console.log(JSON.stringify({ ${address ? "address: 't7', " : ''}status: { state: states[0] } }));
} else if (command === 'send') {
  appendFileSync(${JSON.stringify(join(w.dir, 'typed.txt'))}, terminal + ' ' + text + '\\n');
  const env = { ...process.env, AINOFLOW_SESSION: '', HC_TERMINAL_ID: 't7' };
  const read = spawnSync(process.execPath, [${JSON.stringify(cli)}, 'read'], { env, encoding: 'utf8' });
  const top = Math.max(...JSON.parse(read.stdout).items.map((item) => item.sequence));
  spawnSync(process.execPath, [${JSON.stringify(cli)}, 'ack', String(top)], { env, stdio: 'inherit' });
} else process.exit(1);
`);
  writeFileSync(join(bin, 'hc'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(join(bin, 'hc'), 0o755);
  return bin;
}

test('wake types one line without a body into the Herdr agent once it is idle, and the woken terminal reads and acknowledges',
  { skip: process.platform === 'win32' && 'the stand-in hc is a shell script' }, async () => {
    const service = messaging({ events: [event(1, { fromOwner: true, from: null, channelName: 'Team; rm -rf ~' })], arrive: { 1: [event(2, { fromOwner: true, from: null })] } });
    const w = await world({ config: woken, answer: service.answer });
    try {
      const bin = fakeHc(w, ['working', 'blocked', 'idle']);
      const result = await w.run(['wake', '--agent', 'reviewer', '--max-runs', '1'], { ...fast, PATH: [bin, process.env.PATH].join(delimiter) });
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, /the agent is working; the wake-up waits/);
      assert.match(result.stderr, /the agent is blocked; the wake-up waits until it is idle or done, and never answers its dialog/);
      const typed = readFileSync(join(w.dir, 'typed.txt'), 'utf8');
      assert.match(typed, /^t7 Ainoflow: 1 message\(s\) wait for demo\/root in "Team rm -rf", the owner among them\. Handle them with the ainoflow-handle-chat skill/);
      assert.doesNotMatch(typed, /message 1/, 'never a body');
      assert.equal(service.acked(), 1, 'the woken terminal acknowledged as the listening session');
      assert.equal(existsSync(join(w.keys, 'demo.agent-1.listener.json')), false, 'the record goes when on ends');
    } finally { w.done(); }
  });

test('a terminal hc names no address for is not typed into, since its session could not read or acknowledge',
  { skip: process.platform === 'win32' && 'the stand-in hc is a shell script' }, async () => {
    const service = messaging({ events: [event(1, { fromOwner: true, from: null })] });
    const w = await world({ config: woken, answer: service.answer });
    try {
      const bin = fakeHc(w, ['idle'], { address: null });
      const result = await w.run(['wake', '--agent', 'reviewer'], { ...fast, PATH: [bin, process.env.PATH].join(delimiter) });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /hc named no terminal id for the agent, so its session could not be recorded/);
      assert.equal(existsSync(join(w.dir, 'typed.txt')), false);
    } finally { w.done(); }
  });
