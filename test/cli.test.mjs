import assert from 'node:assert/strict';
import test from 'node:test';
import { usageOf, version } from '../lib/about.mjs';
import { COMMANDS } from '../lib/cli.mjs';
import { key, world } from './world.fixture.mjs';

const SCRIPTS = ['headers', 'watch', 'listening', 'outgoing', 'store-key', 'setup'];

test('help lists the commands, and an unknown command says so', async () => {
  const w = await world();
  try {
    const help = await w.run(['help']);
    assert.equal(help.status, 0);
    for (const name of ['api', 'send', 'read', 'headers', 'watch', 'setup']) assert.ok(help.stdout.split(/[\s,]+/).includes(name), name);
    const unknown = await w.run(['nothing']);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /Unknown command "nothing"/);
  } finally { w.done(); }
});

test('every command prints the usage at the top of its module with --help, -h or help <command>, and does nothing else', async () => {
  const w = await world();
  try {
    for (const [name, file] of [...Object.entries(COMMANDS), ...SCRIPTS.map((script) => [script, `${script}.mjs`])]) {
      const text = usageOf(file);
      assert.match(text, new RegExp(`(^|\\s)${name}(\\s|$)`, 'm'), `the usage of ${name} names it`);
      for (const args of [[name, '--help'], [name, 'list', '-h'], ['help', name]]) {
        const result = await w.run(args);
        assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
        assert.equal(result.stdout, `${text}\n`, args.join(' '));
        assert.equal(result.stderr, '', args.join(' '));
      }
    }
    assert.equal(w.seen.length, 0, 'help sends nothing');
    const unknown = await w.run(['help', 'nothing']);
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /Unknown command "nothing"/);
    const after = await w.run(['outgoing', '--check', '-', '--', '--help'], {}, 'plain text');
    assert.notEqual(after.stdout, `${usageOf('outgoing.mjs')}\n`, 'a --help after -- is an argument, not a question');
  } finally { w.done(); }
});

test('--version prints the version of the package', async () => {
  const w = await world();
  try {
    const result = await w.run(['--version']);
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), version());
  } finally { w.done(); }
});

test('a command works on the session connection and its key; a session without one reaches nothing', async () => {
  const w = await world({ config: { version: 2, label: 'demo', connections: [{ name: 'chat', areas: ['messaging'], sessions: 'chat' }] } });
  try {
    const plain = await w.run(['api', 'GET', '/api/v1/whoami']);
    assert.equal(plain.status, 4, 'not this session\'s to do');
    assert.match(plain.stderr, /No connection serves every session/);
    const unknown = await w.run(['api', 'GET', '/api/v1/whoami'], { AINOFLOW_CONNECTION: 'mail' });
    assert.equal(unknown.status, 4);
    assert.match(unknown.stderr, /names "mail", which this project does not have/);
    assert.equal(w.seen.length, 0);
    // The path without its leading slash, as Git Bash on Windows leaves it; a path Git Bash rewrote says so.
    const named = await w.run(['api', 'GET', 'api/v1/whoami'], { AINOFLOW_CONNECTION: 'chat' });
    assert.equal(named.status, 0, named.stderr);
    assert.equal(w.seen.at(-1).url, '/api/v1/whoami');
    const rewritten = await w.run(['api', 'GET', 'C:/Program Files/Git/api/v1/whoami'], { AINOFLOW_CONNECTION: 'chat' });
    assert.equal(rewritten.status, 1);
    assert.match(rewritten.stderr, /Git Bash turned a leading \/ into a file path/);
    assert.equal(w.seen[0].headers.authorization, `Bearer ${key}`);
    assert.equal(w.seen[0].headers['x-agent'], 'agent-1');
    const memory = await w.run(['api', 'GET', '/api/v1/memory/notes/a'], { AINOFLOW_CONNECTION: 'chat' });
    assert.equal(memory.status, 1);
    assert.match(memory.stderr, /connection "chat", which has no memory/);
  } finally { w.done(); }
});

test('the account has no key for the label: it says how to get one and prints no key', async () => {
  const w = await world({ config: { version: 2, label: 'other' } });
  try {
    const result = await w.run(['api', 'GET', '/api/v1/whoami']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no Ainoflow key for "other"/);
    assert.doesNotMatch(result.stdout + result.stderr, /example-secret/);
  } finally { w.done(); }
});
