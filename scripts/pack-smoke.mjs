// Packs the package, installs the tarball the way a machine's maintainer does (npm install -g, here into an empty
// prefix), and runs the installed ainoflow: --version, --help, the usage of some commands, and status, first in a
// repository with no key for its label, then with a key against a stand-in service. On Linux and macOS the installed
// package is made read-only first, as it is when root installs it: the command must never write into its own folder.
// With a directory argument the tarball that passed is kept there, so a release publishes the very file these
// checks ran on.
//   node scripts/pack-smoke.mjs [<directory>]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const keep = process.argv[2] ? resolve(process.argv[2]) : undefined;
const work = mkdtempSync(join(tmpdir(), 'ainoflow-pack-'));
// npm and an installed command are .cmd files on Windows, which start only through a shell there.
const windows = process.platform === 'win32';
const quote = (arg) => (windows && /[\s&|<>^"]/.test(arg) ? `"${arg}"` : arg);
const run = (command, args, options = {}) => execFileSync(quote(command), args.map(quote), { encoding: 'utf8', shell: windows, stdio: ['ignore', 'pipe', 'inherit'], ...options });
// The installed command, with its output and exit code, in an environment of no session and no project.
const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(AINOFLOW_|CLAUDE|CI$)/.test(name)));
const ainoflow = (bin, args, { cwd, env = {} }) => new Promise((done) => {
  const child = spawn(quote(bin), args.map(quote), { cwd, env: { ...clean, ...env }, shell: windows });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('close', (status) => done({ status, stdout, stderr }));
});
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepare', 'preprepare', 'postprepare'];

const http = createServer((req, res) => {
  const known = req.headers.authorization === 'Bearer akv1.example-smoke-key';
  res.writeHead(known ? 200 : 401, { 'Content-Type': 'application/json' }).end(JSON.stringify(known
    ? { kid: 'kid_SMOKE', agent: { id: 'agent-1', name: 'demo/root' }, projects: [{ id: 'p-1', name: 'Demo', level: 'write', isHome: true }] }
    : { title: 'The credential does not authenticate.' }));
});
try {
  const packed = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', work], { cwd: root }))[0];
  const tarball = join(work, packed.filename);
  const files = packed.files.map((file) => file.path).sort();
  const unexpected = files.filter((path) => !/^(bin\/ainoflow\.mjs|lib\/.+|package\.json|README\.md|LICENSE|CHANGELOG\.md)$/.test(path) || /\.test\.|fixture/.test(path));
  assert.deepEqual(unexpected, [], 'the tarball carries only the command, its library and its documents');
  for (const path of ['bin/ainoflow.mjs', 'lib/cli.mjs', 'lib/project-run.mjs', 'lib/templates/agent-card.md', 'README.md', 'LICENSE']) assert.ok(files.includes(path), `the tarball lacks ${path}`);
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies']) assert.equal(manifest[field], undefined, `package.json has ${field}`);
  assert.deepEqual(INSTALL_SCRIPTS.filter((name) => manifest.scripts?.[name]), [], 'package.json has no install scripts');

  // A global install into an empty prefix: on Linux and macOS npm links prefix/bin/ainoflow to the package.
  const prefix = join(work, 'prefix');
  run('npm', ['install', '--global', '--prefix', prefix, '--no-audit', '--no-fund', tarball]);
  const bin = windows ? join(prefix, 'ainoflow.cmd') : join(prefix, 'bin', 'ainoflow');
  const installed = windows ? join(prefix, 'node_modules', '@ainoflow', 'cli') : join(prefix, 'lib', 'node_modules', '@ainoflow', 'cli');
  if (!windows) {
    const lock = (dir) => { for (const entry of readdirSync(dir)) { const path = join(dir, entry); if (statSync(path).isDirectory()) lock(path); chmodSync(path, statSync(path).mode & ~0o222); } chmodSync(dir, statSync(dir).mode & ~0o222); };
    lock(installed);
  }

  const project = join(work, 'checkout');
  mkdirSync(join(project, 'src'), { recursive: true });
  for (const args of [['init', '-q'], ['remote', 'add', 'origin', 'https://github.com/example/Demo.git']]) run('git', args, { cwd: project });
  const keys = join(work, 'keys');
  mkdirSync(keys);
  const env = { AINOFLOW_KEY_DIR: keys };

  const version = await ainoflow(bin, ['--version'], { cwd: project, env });
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), manifest.version);
  const help = await ainoflow(bin, ['--help'], { cwd: project, env });
  assert.match(help.stdout, /ainoflow status/);
  // The usage of a command is read from the installed module, so it must travel in the package.
  for (const name of ['status', 'setup', 'send']) {
    const usage = await ainoflow(bin, [name, '--help'], { cwd: project, env });
    assert.equal(usage.status, 0, `${name} --help: ${usage.stderr}`);
    assert.match(usage.stdout, new RegExp(`\\b${name}\\b`), `${name} --help`);
  }

  const missing = await ainoflow(bin, ['status'], { cwd: join(project, 'src'), env });
  assert.equal(missing.status, 3, missing.stderr);
  const none = JSON.parse(missing.stdout);
  assert.equal(none.label, 'demo');
  assert.equal(none.labelFrom, 'origin');
  assert.equal(none.connected, false);
  assert.equal(none.version, manifest.version);

  await new Promise((done) => http.listen(0, '127.0.0.1', done));
  writeFileSync(join(keys, 'demo.env'), 'AINOFLOW_API_KEY=akv1.example-smoke-key\nAINOFLOW_AGENT_ID=agent-1\n', { mode: 0o600 });
  const connected = await ainoflow(bin, ['status'], { cwd: project, env: { ...env, AINOFLOW_API_BASE: `http://127.0.0.1:${http.address().port}`, AINOFLOW_ALLOW_LOOPBACK: '1' } });
  assert.equal(connected.status, 0, connected.stderr);
  const status = JSON.parse(connected.stdout);
  assert.equal(status.connected, true);
  assert.deepEqual(status.project, { id: 'p-1', name: 'Demo', level: 'write' });
  assert.doesNotMatch(connected.stdout + connected.stderr, /example-smoke/);

  console.log(`pack smoke ok: ${packed.filename} (${files.length} files), ainoflow ${version.stdout.trim()}, installed ${windows ? 'writable (Windows)' : 'read-only'}`);
  if (keep) {
    mkdirSync(keep, { recursive: true });
    copyFileSync(tarball, join(keep, packed.filename));
    console.log(`kept ${join(keep, packed.filename)}`);
  }
} finally {
  http.close();
  // The read-only package is made writable again, so the temporary folder can be removed.
  if (!windows) { try { run('chmod', ['-R', 'u+w', work]); } catch { /* removed below as far as it goes */ } }
  rmSync(work, { recursive: true, force: true });
}
