import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Stop } from '../lib/keyfile.mjs';
import { context, needArea } from '../lib/session.mjs';
import { world } from './world.fixture.mjs';

function project(config) {
  const dir = mkdtempSync(join(tmpdir(), 'ainoflow-session-'));
  mkdirSync(join(dir, 'project', '.ainoflow'), { recursive: true });
  mkdirSync(join(dir, 'keys'));
  writeFileSync(join(dir, 'project', '.ainoflow', 'config.json'), JSON.stringify(config));
  writeFileSync(join(dir, 'keys', 'demo.env'), 'AINOFLOW_API_KEY=akv1.example-secret-key\nAINOFLOW_AGENT_ID=agent-1\n');
  process.env.AINOFLOW_KEY_DIR = join(dir, 'keys');
  process.env.AINOFLOW_PROJECT_DIR = join(dir, 'project');
  return () => { delete process.env.AINOFLOW_KEY_DIR; delete process.env.AINOFLOW_PROJECT_DIR; rmSync(dir, { recursive: true, force: true }); };
}

test('the context holds the connection, its key, the agent and the policy in force', () => {
  const done = project({ version: 2, label: 'demo', policy: { names: 'optional' } });
  try {
    const ctx = context({});
    assert.equal(ctx.connection.name, 'main');
    assert.equal(ctx.stored.agentId, 'agent-1');
    assert.equal(ctx.agent, 'agent-1');
    assert.equal(context({ AINOFLOW_AGENT: 'demo/t2' }).agent, 'demo/t2');
    assert.deepEqual(ctx.policy, { names: 'optional' }, 'outside Git the file is all there is');
  } finally { done(); }
});

test('an area the connection lacks stops with the way to get it', () => {
  const done = project({ version: 2, label: 'demo', connections: [{ name: 'main', areas: ['messaging'], sessions: 'all' }] });
  try {
    const ctx = context({});
    needArea(ctx, 'messaging');
    assert.throws(() => needArea(ctx, 'files'), (error) => error instanceof Stop && /connection "main", which has no files/.test(error.message));
  } finally { done(); }
});

// The test world's project made a Git repository with an origin; its .ainoflow/config.json is committed only on asking.
const gitIn = (cwd, ...args) => {
  const run = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });
  assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
};
function repository(w, { commitConfig = false } = {}) {
  gitIn(w.project, 'init', '-q');
  gitIn(w.project, 'remote', 'add', 'origin', 'https://example.com/team/demo.git');
  writeFileSync(join(w.project, 'README.md'), 'x\n');
  gitIn(w.project, 'add', 'README.md', ...(commitConfig ? ['.ainoflow/config.json'] : []));
  gitIn(w.project, 'commit', '-qm', 'first');
}
const ok = () => [200, { agent: { id: 'agent-1', name: 'demo/root' }, kid: 'k', projects: [{ id: 'p', name: 'Demo', level: 'write', isHome: true }], homeProjectId: 'p' }];

test('until .ainoflow/config.json is committed only what changes nothing runs: the rest exits 4 and sends nothing', async () => {
  const w = await world({ answer: ok });
  try {
    repository(w);
    const changes = [
      ['send', 'Team', '--body', '-'],
      ['read'],
      ['ack', '3'],
      ['channel', 'create', 'New'],
      ['agent', 'register', 'demo/t2'],
      ['memory', 'put', 'note', '--body', '-'],
      ['data', 'delete', 'orders', 'a'],
      ['files', 'link', 'docs', 'a', '--out', join(w.dir, 'link.txt')],
      ['link', 'Team', '--out', join(w.dir, 'link.txt')],
      ['api', 'POST', '/api/v1/messaging/messages', '--body', '-'],
      ['api', 'DELETE', '/api/v1/memory/main/note'],
      ['channel', 'leave', 'Team'],
      ['agent', 'delete', 'demo/t2'],
      ['headers'],
    ];
    for (const args of changes) {
      const result = await w.run(args, {}, 'plain text');
      assert.equal(result.status, 4, `${args.join(' ')}: ${result.stderr}`);
      assert.match(result.stderr, /Run `ainoflow setup` first/, args.join(' '));
      assert.equal(result.stdout, '', args.join(' '));
    }
    assert.deepEqual(w.seen.filter((request) => request.method !== 'GET'), [], 'nothing but GET went out');
    for (const args of [['whoami'], ['api', 'GET', '/api/v1/whoami']]) assert.equal((await w.run(args)).status, 0, args.join(' '));
    const status = JSON.parse((await w.run(['status'])).stdout);
    assert.equal(status.connected, true);
    assert.equal(status.configured, false);
    assert.match(status.next, /ainoflow setup/);
  } finally { w.done(); }
});

test('once committed the configuration is in force; an edit of the working tree that widens it is not', async () => {
  const committed = { version: 2, label: 'demo', connections: [{ name: 'chat', areas: ['messaging'], sessions: 'chat' }] };
  const w = await world({ config: committed, answer: ok });
  try {
    repository(w, { commitConfig: true });
    const named = await w.run(['api', 'POST', '/api/v1/messaging/things', '--body', '-'], { AINOFLOW_CONNECTION: 'chat' }, 'plain text');
    assert.equal(named.status, 0, named.stderr);
    const status = JSON.parse((await w.run(['status'])).stdout);
    assert.equal(status.configured, true);
    assert.equal(status.next, undefined);
    assert.equal((await w.run(['headers'])).status, 0);
    // The session edits the file to give every session the connection: the committed choice stays in force.
    writeFileSync(join(w.project, '.ainoflow', 'config.json'), JSON.stringify({ ...committed, connections: [{ ...committed.connections[0], sessions: 'all' }] }));
    const plain = await w.run(['api', 'GET', '/api/v1/whoami']);
    assert.equal(plain.status, 1);
    assert.match(plain.stderr, /differ from the committed ones/);
    assert.match(plain.stderr, /No connection serves every session/);
  } finally { w.done(); }
});

test('the queue moves only through read and ack: api refuses the events routes, however the path is written', async () => {
  const w = await world({ answer: ok });
  try {
    for (const path of ['/api/v1/messaging/events', '/api/v1/messaging/events/ack', '/api/v1/messaging//Events?wait=1', '/api/v1/messaging/%65vents']) {
      const result = await w.run(['api', 'GET', path]);
      assert.equal(result.status, 4, path);
      assert.match(result.stderr, /ainoflow read/, path);
    }
    assert.equal(w.seen.length, 0);
  } finally { w.done(); }
});
