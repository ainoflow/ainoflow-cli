import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { forClient, installed } from '../lib/project-run.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fake = (file, from) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `export async function runCli(argv) { console.log(JSON.stringify({ from: ${JSON.stringify(from)}, args: argv.slice(2), cwd: process.cwd(), dir: process.env.AINOFLOW_PROJECT_DIR ?? null })); }`);
};
function project() {
  const dir = mkdtempSync(join(tmpdir(), 'ainoflow-run-'));
  const root = join(dir, 'project');
  mkdirSync(join(root, '.ainoflow'), { recursive: true });
  copyFileSync(join(here, '..', 'lib', 'project-run.mjs'), join(root, '.ainoflow', 'run.mjs'));
  const run = (args, env, cwd = root) => spawnSync(process.execPath, [join(root, '.ainoflow', 'run.mjs'), ...args], { cwd, encoding: 'utf8', env: { ...process.env, AINOFLOW_CLI: '', PATH: dirname(process.execPath), ...env } });
  return { dir, root, run, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('it starts the installed command with every argument, in the folder it was started in, and names no folder in the environment', () => {
  const p = project();
  try {
    const cli = join(p.dir, 'checkout', 'lib', 'cli.mjs');
    fake(cli, 'checkout');
    mkdirSync(join(p.root, 'src'));
    const result = p.run(['send', 'Team', '--to', 'x'], { AINOFLOW_CLI: cli }, join(p.root, 'src'));
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { from: 'checkout', args: ['send', 'Team', '--to', 'x'], cwd: realpathSync(join(p.root, 'src')), dir: null });
  } finally { p.done(); }
});

test('the hooks and the headers helper run in the project the file belongs to, from wherever the client starts them', () => {
  const p = project();
  try {
    const cli = join(p.dir, 'checkout', 'lib', 'cli.mjs');
    fake(cli, 'checkout');
    const elsewhere = join(p.dir, 'another-repository');
    mkdirSync(elsewhere);
    for (const args of [['outgoing'], ['outgoing', 'demo'], ['listening'], ['headers', 'demo']]) {
      const result = p.run(args, { AINOFLOW_CLI: cli }, elsewhere);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(result.stdout).cwd, realpathSync(p.root), args.join(' '));
    }
    for (const args of [['outgoing', '--check', 'draft.md'], ['outgoing', '--check=draft.md'], ['outgoing', '--names-none'], ['send', 'Team', '--body-file', 'draft.md']]) {
      assert.equal(JSON.parse(p.run(args, { AINOFLOW_CLI: cli }, elsewhere).stdout).cwd, realpathSync(elsewhere), args.join(' '));
    }
    assert.equal(forClient(['status']), false);
  } finally { p.done(); }
});

test('it finds a global npm install on Windows and on Linux or macOS, and the command link', () => {
  const p = project();
  try {
    const windows = join(p.dir, 'npm-win');
    fake(join(windows, 'node_modules', '@ainoflow', 'cli', 'lib', 'cli.mjs'), 'windows');
    assert.match(installed({ PATH: windows }), /npm-win/);
    const unix = join(p.dir, 'prefix');
    fake(join(unix, 'lib', 'node_modules', '@ainoflow', 'cli', 'lib', 'cli.mjs'), 'unix');
    mkdirSync(join(unix, 'bin'));
    assert.match(installed({ PATH: [join(p.dir, 'empty'), join(unix, 'bin')].join(delimiter) }), /prefix/);
    if (process.platform !== 'win32') {
      const pkg = join(p.dir, 'store', 'cli');
      fake(join(pkg, 'lib', 'cli.mjs'), 'linked');
      mkdirSync(join(pkg, 'bin'));
      writeFileSync(join(pkg, 'bin', 'ainoflow.mjs'), '');
      mkdirSync(join(p.dir, 'links'));
      symlinkSync(join(pkg, 'bin', 'ainoflow.mjs'), join(p.dir, 'links', 'ainoflow'));
      assert.match(installed({ PATH: join(p.dir, 'links') }), /store/);
    }
    assert.equal(installed({ PATH: join(p.dir, 'empty') }), null);
  } finally { p.done(); }
});

test('without the command it says how to install it and exits 1', () => {
  const p = project();
  try {
    const result = p.run(['status']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /npm install -g @ainoflow\/cli/);
  } finally { p.done(); }
});
