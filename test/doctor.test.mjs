import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { key, world } from './world.fixture.mjs';

const otherKey = 'akv1.example-other-key';
const who = (projects) => ({ kid: 'k', agent: { id: 'agent-1', name: 'demo/root' }, projects, areas: [] });
const answers = {
  [`Bearer ${key}`]: who([{ id: 'p', name: 'Demo', level: 'write', isHome: true }]),
  [`Bearer ${otherKey}`]: who([{ id: 'm', name: 'Mailbox', level: 'read', isHome: true }, { id: 'p', name: 'Demo', level: 'read' }]),
};
const answer = (req) => (answers[req.headers.authorization] ? [200, answers[req.headers.authorization]] : [401, { title: 'The credential does not authenticate.' }]);
const doctor = async (w) => { const result = await w.run(['doctor']); return { ...result, out: JSON.parse(result.stdout) }; };
const check = (out, name) => out.checks.find((entry) => entry.check === name);

test('a project set up and connected passes every check, and doctor changes nothing', async () => {
  const w = await world({ answer });
  try {
    assert.equal((await w.run(['setup', '--clients', 'claude,codex'])).status, 0);
    const before = w.seen.filter((request) => request.method !== 'GET').length;
    const result = await doctor(w);
    assert.equal(result.status, 0, JSON.stringify(result.out.checks.filter((entry) => !entry.ok)));
    assert.equal(result.out.ok, true);
    assert.match(check(result.out, 'connection "main"').detail, /agent demo\/root, project Demo at level write/);
    assert.equal(check(result.out, 'policy').detail, 'strict');
    assert.equal(w.seen.filter((request) => request.method !== 'GET').length, before, 'nothing but GET');
    assert.doesNotMatch(result.stdout + result.stderr, /example-secret|akv1/);
  } finally { w.done(); }
});

test('doctor names what is missing and the step that fixes it, and fails', async () => {
  const w = await world({ answer, names: null });
  try {
    const result = await doctor(w);
    assert.equal(result.status, 1);
    assert.equal(check(result.out, 'private names').ok, false);
    assert.match(check(result.out, 'private names').next, /names-none/);
    assert.equal(check(result.out, 'run.mjs').ok, false);
    assert.match(check(result.out, 'run.mjs').next, /ainoflow setup/);
    rmSync(join(w.keys, 'demo.env'));
    const nokey = await doctor(w);
    assert.match(check(nokey.out, 'connection "main"').detail, /holds no key for "demo"/);
  } finally { w.done(); }
});

test('an untrusted connection whose key reaches the project\'s own projects is a warning, and a refused key fails', async () => {
  const config = { version: 2, label: 'demo', connections: [{ name: 'main', sessions: 'all' }, { name: 'intake', label: 'demo-intake', areas: ['inbox'], sessions: 'intake', untrusted: true }] };
  const w = await world({ config, answer });
  try {
    writeFileSync(join(w.keys, 'demo-intake.env'), `AINOFLOW_API_KEY=${otherKey}\nAINOFLOW_AGENT_ID=agent-1\n`);
    assert.equal((await w.run(['setup', '--clients', 'claude'])).status, 0);
    const result = await doctor(w);
    const separation = check(result.out, 'separation of "intake"');
    assert.equal(separation.ok, false);
    assert.equal(separation.warning, true);
    assert.match(separation.detail, /reaches 1 project/);
    assert.equal(result.status, 0, 'a warning does not fail');
    writeFileSync(join(w.keys, 'demo-intake.env'), 'AINOFLOW_API_KEY=akv1.example-revoked\nAINOFLOW_AGENT_ID=agent-1\n');
    const refused = await doctor(w);
    assert.equal(refused.status, 1);
    assert.match(check(refused.out, 'connection "intake"').detail, /was refused: 401/);
    assert.doesNotMatch(refused.stdout, /example-revoked/);
  } finally { w.done(); }
});

test('in Git a configuration not committed fails, and a working copy that differs is a warning', async () => {
  const w = await world({ answer });
  try {
    const git = (...args) => assert.equal(spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'init.defaultBranch=main', ...args], { cwd: w.project }).status, 0, args.join(' '));
    git('init', '-q');
    git('remote', 'add', 'origin', 'https://example.com/team/demo.git');
    const result = await doctor(w);
    assert.equal(check(result.out, 'configuration').ok, false);
    assert.match(check(result.out, 'configuration').next, /commit \.ainoflow/);
    git('add', '.ainoflow/config.json');
    git('commit', '-qm', 'config');
    assert.equal((await w.run(['connection', 'add', 'chat', '--areas', 'messaging'])).status, 0);
    const differs = check((await doctor(w)).out, 'working copy');
    assert.equal(differs.warning, true);
    assert.match(differs.detail, /differ from the committed ones/);
  } finally { w.done(); }
});
