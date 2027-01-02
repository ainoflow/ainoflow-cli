import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { world } from './world.fixture.mjs';

const read = (w) => JSON.parse(readFileSync(join(w.project, '.ainoflow', 'config.json'), 'utf8'));

test('add writes a connection beside the default one, with a named session unless told otherwise; list shows it', async () => {
  const w = await world({ config: { version: 2, label: 'demo' } });
  try {
    const added = await w.run(['connection', 'add', 'intake', '--label', 'demo-intake', '--areas', 'inbox,storage', '--untrusted']);
    assert.equal(added.status, 0, added.stderr);
    assert.deepEqual(read(w).connections, [
      { name: 'main', areas: 'all', sessions: 'all' },
      { name: 'intake', label: 'demo-intake', areas: ['inbox', 'storage'], sessions: 'intake', untrusted: true },
    ]);
    assert.match(JSON.parse(added.stdout).next, /Commit .*config\.json/);
    const listed = JSON.parse((await w.run(['connection', 'list'])).stdout);
    assert.equal(listed.configured, true, 'outside Git the file is in force as written');
    assert.deepEqual(listed.connections.map(({ name, label, key }) => [name, label, key]), [['main', 'demo', 'held'], ['intake', 'demo-intake', 'missing']]);
    assert.equal(w.seen.length, 0, 'nothing is sent');
  } finally { w.done(); }
});

test('add refuses a name taken, a second connection for every session, and areas the command does not know; remove takes one away', async () => {
  const w = await world({ config: { version: 2, label: 'demo' } });
  try {
    const before = readFileSync(join(w.project, '.ainoflow', 'config.json'), 'utf8');
    for (const args of [['main', '--areas', 'all'], ['chat', '--areas', 'all', '--sessions', 'all'], ['chat', '--areas', 'mail'], ['chat']]) {
      const result = await w.run(['connection', 'add', ...args]);
      assert.equal(result.status, 1, args.join(' '));
    }
    assert.equal(readFileSync(join(w.project, '.ainoflow', 'config.json'), 'utf8'), before, 'a refused change writes nothing');
    assert.equal((await w.run(['connection', 'add', 'chat', '--areas', 'messaging'])).status, 0);
    const removed = await w.run(['connection', 'remove', 'main']);
    assert.equal(removed.status, 0, removed.stderr);
    assert.deepEqual(read(w).connections, [{ name: 'chat', areas: ['messaging'], sessions: 'chat' }]);
    assert.match(JSON.parse(removed.stdout).next, /No connection serves every session now/);
    assert.equal((await w.run(['connection', 'remove', 'main'])).status, 3);
  } finally { w.done(); }
});

test('in Git a connection added counts once committed: list shows the committed ones in force and the working tree beside them', async () => {
  const w = await world({ config: { version: 2, label: 'demo' } });
  try {
    const git = (...args) => assert.equal(spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'init.defaultBranch=main', ...args], { cwd: w.project }).status, 0, args.join(' '));
    git('init', '-q');
    git('remote', 'add', 'origin', 'https://example.com/team/demo.git');
    git('add', '.ainoflow/config.json');
    git('commit', '-qm', 'config');
    assert.equal((await w.run(['connection', 'add', 'intake', '--label', 'demo-intake', '--areas', 'inbox'])).status, 0);
    const listed = JSON.parse((await w.run(['connection', 'list'])).stdout);
    assert.deepEqual(listed.connections.map(({ name }) => name), ['main']);
    assert.deepEqual(listed.working.map(({ name }) => name), ['main', 'intake']);
    // A format-1 file moves to format 2 when a connection is added.
    writeFileSync(join(w.project, '.ainoflow', 'config.json'), JSON.stringify({ label: 'demo', features: ['chat'], servers: 'opt-in' }));
    assert.equal((await w.run(['connection', 'add', 'data', '--areas', 'memory', '--sessions', 'all'])).status, 0);
    assert.deepEqual(read(w).connections.map(({ name, sessions }) => [name, sessions]), [['chat', 'chat'], ['data', 'all']]);
    assert.equal(read(w).version, 2);
  } finally { w.done(); }
});

test('a folder of no project changes nothing', async () => {
  const w = await world();
  try {
    rmSync(join(w.project, '.ainoflow'), { recursive: true });
    const result = await w.run(['connection', 'add', 'chat', '--areas', 'messaging']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /belongs to no project/);
  } finally { w.done(); }
});
