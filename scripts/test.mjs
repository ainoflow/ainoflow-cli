#!/usr/bin/env node
// The one check of this repository: npm test. The repository checks first, then every test in test/.
// The list of test files is built here, because `node --test <folder>` means different things in Node 20 and 22.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const node = (args) => spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' }).status;
const tests = readdirSync(join(root, 'test')).filter((name) => name.endsWith('.test.mjs')).sort().map((name) => `test/${name}`);

const steps = [];
if (existsSync(join(root, 'scripts', 'check-repo.mjs'))) steps.push(['scripts/check-repo.mjs']);
steps.push(['--test', ...tests]);
for (const step of steps) {
  const status = node(step);
  if (status !== 0) process.exit(status ?? 1);
}
