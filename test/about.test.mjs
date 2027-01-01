import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { usageOf, version } from '../lib/about.mjs';

test('the version is the one package.json holds', () => {
  assert.equal(version(), JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
});

test('the usage of a module is its top comment without the comment marks, and no code', () => {
  const status = usageOf('status.mjs');
  assert.match(status, /^ainoflow status\n/);
  assert.doesNotMatch(status, /^\/\/|^import /m);
  const cli = usageOf('cli.mjs');
  assert.match(cli, /^ainoflow <command>/, 'a first line that starts the file as a script is left out');
  const messaging = usageOf('messaging.mjs');
  assert.match(messaging, /^ {2}send /m, 'the indentation after the comment mark stays');
});
