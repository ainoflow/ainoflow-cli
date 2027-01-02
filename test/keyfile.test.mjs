import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Stop, agentOf, apiBase, projectDir, readKeyFile, writeKeyFile } from '../lib/keyfile.mjs';

const here = dirname(fileURLToPath(import.meta.url));
// The real path, as the command reports it (on Windows a temporary folder may have a short name such as RUNNER~1).
const temp = () => realpathSync.native(mkdtempSync(join(tmpdir(), 'ainoflow-keyfile-')));

test('a key file round-trips, is private, and reads with either line ending', () => {
  const dir = temp();
  try {
    const file = join(dir, 'keys', 'demo.env');
    writeKeyFile(file, { key: 'akv1.example-key', agentId: 'agent-1', agentName: 'demo/root' });
    assert.deepEqual(readKeyFile(file), { key: 'akv1.example-key', agentId: 'agent-1', agentName: 'demo/root' });
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
    writeFileSync(file, '# note\r\nAINOFLOW_API_KEY=akv1.example-key\r\nAINOFLOW_AGENT_ID=agent-1\r\n');
    assert.equal(readKeyFile(file).agentId, 'agent-1');
    assert.equal(readKeyFile(join(dir, 'none.env')), null);
    writeKeyFile(file, { key: 'akv1.example-next', agentId: 'agent-2' });
    assert.deepEqual(readKeyFile(file), { key: 'akv1.example-next', agentId: 'agent-2', agentName: undefined });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the session agent wins over the stored one', () => {
  assert.equal(agentOf({ agentId: 'agent-1' }, { AINOFLOW_AGENT: 'demo/t2' }), 'demo/t2');
  assert.equal(agentOf({ agentId: 'agent-1', agentName: 'demo/root' }, {}), 'agent-1');
});

test('the project folder is found from a subfolder; a label given must be the project\'s, a new one too', () => {
  const dir = temp();
  try {
    mkdirSync(join(dir, '.ainoflow'));
    mkdirSync(join(dir, 'src', 'deep'), { recursive: true });
    const connections = [{ name: 'main', sessions: 'all' }, { name: 'chat', label: 'demo-chat', areas: ['messaging'], sessions: 'chat' }];
    writeFileSync(join(dir, '.ainoflow', 'config.json'), JSON.stringify({ version: 2, label: 'demo', connections }));
    assert.equal(projectDir(join(dir, 'src', 'deep')), dir);
    const script = `import { projectLabel } from ${JSON.stringify(pathToFileURL(join(here, '..', 'lib', 'keyfile.mjs')).href)}; const [given] = process.argv.slice(1); console.log(projectLabel(given || undefined));`;
    const label = (args, env = {}) => spawnSync(process.execPath, ['--input-type=module', '-e', script, ...args], { cwd: join(dir, 'src'), encoding: 'utf8', env: { ...process.env, ...env } });
    assert.equal(label([]).stdout.trim(), 'demo');
    assert.equal(label(['demo-chat']).stdout.trim(), 'demo-chat');
    assert.equal(label([], { AINOFLOW_LABEL: 'other' }).stdout.trim(), 'demo', 'AINOFLOW_LABEL is not read');
    const other = label(['other']);
    assert.equal(other.status, 2);
    assert.match(other.stderr, /"other" is no label of this project \("demo", "demo-chat"\)/);
    assert.equal(other.stdout, '');
    assert.equal(label(['demo-web']).status, 2, 'a label that only starts like the project\'s is another project\'s');
    const bad = label(['Bad Label']);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /label/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the key goes only to the Ainoflow service, or to a test\'s loopback stand-in named twice, whatever AINOFLOW_API_BASE says', () => {
  assert.equal(apiBase({}), 'https://api.ainoflow.io');
  assert.equal(apiBase({ AINOFLOW_API_BASE: 'https://api.ainoflow.io/' }), 'https://api.ainoflow.io');
  assert.equal(apiBase({ AINOFLOW_API_BASE: 'http://127.0.0.1:8080', AINOFLOW_ALLOW_LOOPBACK: '1' }), 'http://127.0.0.1:8080');
  assert.throws(() => apiBase({ AINOFLOW_API_BASE: 'http://127.0.0.1:8080' }), /together with AINOFLOW_ALLOW_LOOPBACK=1/, 'a loopback base alone is refused');
  assert.throws(() => apiBase({ AINOFLOW_API_BASE: 'http://localhost:8080', AINOFLOW_ALLOW_LOOPBACK: 'yes' }), /AINOFLOW_ALLOW_LOOPBACK=1/);
  assert.throws(() => apiBase({ AINOFLOW_API_BASE: 'https://example.com', AINOFLOW_ALLOW_LOOPBACK: '1' }), /may name only https:\/\/api\.ainoflow\.io/, 'the flag opens loopback only');
  for (const base of ['https://example.com', 'https://api.ainoflow.io.example.com', 'http://api.ainoflow.io', 'not an address']) {
    assert.throws(() => apiBase({ AINOFLOW_API_BASE: base }), (error) => error instanceof Stop && /AINOFLOW_API_BASE/.test(error.message), base);
  }
});
