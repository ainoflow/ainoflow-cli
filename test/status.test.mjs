import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { version } from '../lib/about.mjs';
import { key, world } from './world.fixture.mjs';

const me = { kid: 'kid_01TEST', name: 'demo key', agent: { id: 'agent-1', name: 'demo/root' }, homeProjectId: 'p-1',
  projects: [{ id: 'p-1', name: 'Demo', workspaceId: 'w-1', level: 'write', isHome: true }, { id: 'p-2', name: 'Shared', workspaceId: 'w-1', level: 'read', isHome: false }] };

test('a connected project: its label and where it came from, the agent, project and level, and no key', async () => {
  const w = await world({ answer: () => [200, me] });
  try {
    writeFileSync(join(w.keys, 'other.env'), 'AINOFLOW_API_KEY=akv1.example-other-key\nAINOFLOW_AGENT_ID=agent-9\n');
    writeFileSync(join(w.keys, 'third.env'), 'AINOFLOW_API_KEY=akv1.example-third-key\n');
    // A program's own token linked in from elsewhere is no label of this account.
    mkdirSync(join(w.dir, 'tokens'));
    writeFileSync(join(w.dir, 'tokens', 'tool.env'), 'TOOL_TOKEN=example-tool\n');
    try { symlinkSync(join(w.dir, 'tokens', 'tool.env'), join(w.keys, 'tool.env')); } catch { /* Windows without the right to make links */ }
    const result = await w.run(['status']);
    assert.equal(result.status, 0, result.stderr);
    const status = JSON.parse(result.stdout);
    assert.equal(status.connected, true);
    assert.equal(status.version, version(), 'the version of the command itself');
    assert.equal(status.label, 'demo');
    assert.equal(status.labelFrom, '.ainoflow/config.json');
    assert.equal(status.folder, w.project);
    assert.deepEqual(status.agent, { id: 'agent-1', name: 'demo/root' });
    assert.equal(status.kid, 'kid_01TEST');
    assert.deepEqual(status.project, { id: 'p-1', name: 'Demo', level: 'write' });
    assert.equal(status.projects.length, 2);
    assert.equal(status.otherLabels, 2, 'how many other labels, never which');
    assert.equal(w.seen.length, 1);
    assert.equal(w.seen[0].url, '/api/v1/whoami');
    assert.equal(w.seen[0].headers.authorization, `Bearer ${key}`);
    assert.doesNotMatch(result.stdout + result.stderr, /example-|akv1|"other"|other\.env|third/);
  } finally { w.done(); }
});

test('without a key for the label it says how to connect, sends nothing and exits 3', async () => {
  const w = await world();
  try {
    rmSync(join(w.keys, 'demo.env'));
    writeFileSync(join(w.keys, 'other.env'), 'AINOFLOW_API_KEY=akv1.example-other-key\n');
    const result = await w.run(['status']);
    assert.equal(result.status, 3);
    const status = JSON.parse(result.stdout);
    assert.equal(status.connected, false);
    assert.equal(status.version, version());
    assert.equal(status.label, 'demo');
    assert.match(status.next, /no key for "demo"/);
    assert.match(status.next, /incoming/);
    assert.match(status.next, /ainoflow connect --link-file <file> --check/);
    assert.equal(w.seen.length, 0);
    assert.doesNotMatch(result.stdout, /example-other/);
  } finally { w.done(); }
});

test('a refused key is reported with the refusal and exit 1, and never printed', async () => {
  const w = await world({ answer: () => [401, { type: 'about:blank', title: 'The credential does not authenticate.', status: 401 }] });
  try {
    const result = await w.run(['status']);
    assert.equal(result.status, 1);
    const status = JSON.parse(result.stdout);
    assert.equal(status.connected, false);
    assert.match(status.refused, /^401 The credential does not authenticate/);
    assert.match(status.next, /revoked/);
    assert.doesNotMatch(result.stdout + result.stderr, /example-secret/);
  } finally { w.done(); }
});

test('a folder that belongs to no project says so, and no key is read', async () => {
  const w = await world();
  try {
    rmSync(join(w.project, '.ainoflow'), { recursive: true });
    const result = await w.run(['status']);
    assert.equal(result.status, 1);
    const status = JSON.parse(result.stdout);
    assert.equal(status.label, null);
    assert.match(status.next, /belongs to no project/);
    assert.equal(status.keyFile, undefined);
    assert.equal(w.seen.length, 0);
  } finally { w.done(); }
});

test('in a repository without config the label comes from origin', async () => {
  const w = await world({ answer: () => [200, me] });
  try {
    const repo = join(w.dir, 'checkout');
    mkdirSync(join(repo, 'src'), { recursive: true });
    for (const args of [['init', '-q'], ['remote', 'add', 'origin', 'https://github.com/acme/Demo.git']]) assert.equal(spawnSync('git', args, { cwd: repo }).status, 0);
    const result = await w.run(['status'], {}, undefined, join(repo, 'src'));
    assert.equal(result.status, 0, result.stderr);
    const status = JSON.parse(result.stdout);
    assert.equal(status.label, 'demo');
    assert.equal(status.labelFrom, 'origin');
    assert.doesNotMatch(result.stdout, /github\.com/, 'the address of origin is never printed');
  } finally { w.done(); }
});

test('in CI only, a missing key file is replaced by AINOFLOW_API_KEY', async () => {
  const w = await world({ answer: () => [200, me] });
  try {
    rmSync(join(w.keys, 'demo.env'));
    const outside = await w.run(['status'], { AINOFLOW_API_KEY: 'akv1.example-ci-key' });
    assert.equal(outside.status, 3);
    const inside = await w.run(['status'], { CI: 'true', AINOFLOW_API_KEY: 'akv1.example-ci-key' });
    assert.equal(inside.status, 0, inside.stderr);
    assert.equal(JSON.parse(inside.stdout).keyFrom, 'AINOFLOW_API_KEY');
    assert.equal(w.seen[0].headers.authorization, 'Bearer akv1.example-ci-key');
    assert.doesNotMatch(inside.stdout, /example-ci/);
  } finally { w.done(); }
});

test('AINOFLOW_PROJECT_DIR left by another project is not read: the working folder alone names the project', async () => {
  const w = await world({ answer: () => [200, me] });
  try {
    const other = join(w.dir, 'other');
    mkdirSync(join(other, '.ainoflow'), { recursive: true });
    writeFileSync(join(other, '.ainoflow', 'config.json'), JSON.stringify({ version: 2, label: 'other' }));
    writeFileSync(join(w.keys, 'other.env'), 'AINOFLOW_API_KEY=akv1.example-other-key\n');
    const result = await w.run(['status'], { AINOFLOW_PROJECT_DIR: other });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).label, 'demo');
    assert.equal(w.seen[0].headers.authorization, `Bearer ${key}`);
  } finally { w.done(); }
});
