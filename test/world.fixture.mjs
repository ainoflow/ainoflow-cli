// Test fixture, no product code: a project with its settings, the account's key folder, a stand-in service that
// answers what a test sets, and a runner of the command line in that project.
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const key = 'akv1.example-secret-key';

// A project folder outside Git, below parent, whose .ainoflow/config.json names the label: for a test of one script,
// which then runs in it and never reads the label of the repository it runs in.
export function projectFolder(parent, label = 'demo') {
  const dir = join(parent, 'project');
  mkdirSync(join(dir, '.ainoflow'), { recursive: true });
  writeFileSync(join(dir, '.ainoflow', 'config.json'), JSON.stringify({ version: 2, label }));
  return dir;
}

// A folder below parent holding an ainoflow command that runs this checkout, as npm installs one: a shell script for
// Linux, macOS and Git Bash, and a .cmd for Windows. A hook or doctor finds it on a PATH that names the folder.
export function commandOnPath(parent) {
  const bin = join(parent, 'bin');
  const cli = join(here, '..', 'lib', 'cli.mjs');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'ainoflow'), `#!/bin/sh\nexec "${process.execPath.replaceAll('\\', '/')}" "${cli.replaceAll('\\', '/')}" "$@"\n`);
  chmodSync(join(bin, 'ainoflow'), 0o755);
  writeFileSync(join(bin, 'ainoflow.cmd'), `@"${process.execPath}" "${cli}" %*\r\n`);
  return bin;
}

export async function world({ config = { version: 2, label: 'demo' }, names = '# none\n', answer } = {}) {
  // The real path, as the command reports it (on Windows a temporary folder may have a short name).
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ainoflow-cli-')));
  const project = join(dir, 'project');
  const keys = join(dir, 'keys');
  mkdirSync(join(project, '.ainoflow'), { recursive: true });
  mkdirSync(keys);
  writeFileSync(join(project, '.ainoflow', 'config.json'), JSON.stringify(config));
  writeFileSync(join(keys, 'demo.env'), `AINOFLOW_API_KEY=${key}\nAINOFLOW_AGENT_ID=agent-1\nAINOFLOW_AGENT_NAME=demo/root\n`);
  if (names !== null) writeFileSync(join(keys, 'demo.names'), names);
  const seen = [];
  const http = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      const [status, reply] = answer ? answer(req, body) : [200, {}];
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(typeof reply === 'string' ? reply : JSON.stringify(reply));
    });
  });
  await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve));
  const env = { ...process.env, AINOFLOW_API_BASE: `http://127.0.0.1:${http.address().port}`, AINOFLOW_ALLOW_LOOPBACK: '1', AINOFLOW_KEY_DIR: keys,
    AINOFLOW_AGENT: '', AINOFLOW_CONNECTION: '', AINOFLOW_SESSION: '', AINOFLOW_EVENTS_FILE: '', CLAUDE_CODE_SESSION_ID: '', HERDR_PANE_ID: '', HC_TERMINAL_ID: '', CI: '' };
  const run = (args, extra = {}, input, cwd = project) => new Promise((resolve) => {
    const child = spawn(process.execPath, [join(here, '..', 'lib', 'cli.mjs'), ...args], { cwd, env: { ...env, ...extra } });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(input ?? '');
  });
  const file = (name, text) => { const path = join(dir, name); writeFileSync(path, text); return path; };
  return { dir, project, keys, seen, run, file, base: env.AINOFLOW_API_BASE, done: () => { http.close(); rmSync(dir, { recursive: true, force: true }); } };
}

