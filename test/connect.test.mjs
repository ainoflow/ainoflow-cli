import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { key, world } from './world.fixture.mjs';

const secret = 'alnk_' + 'ab'.repeat(32);
const issued = { kind: 'project', apiKey: 'akv1.example-new-key', kid: 'kid_01NEW', keyPrefix: 'akv1.exa', keySuffix: 'key', name: 'demo/root', agentId: 'agent-7',
  homeProjectId: 'p-1', projects: [{ projectId: 'p-1', name: 'Demo', level: 'write', isHome: true }] };
const me = (agent = { id: 'agent-7', name: 'demo/root' }) => ({ kid: 'kid_01NEW', agent, homeProjectId: 'p-1', projects: [{ id: 'p-1', name: 'Demo', level: 'write', isHome: true }] });

// A stand-in that answers the link routes with `claim` and whoami with `who`.
const service = (claim, who = me()) => (req) => (req.url.startsWith('/api/v1/whoami') ? [200, who] : claim(req));
// The invitation as a person pastes it, in the folder for invitations.
function invitation(w, text = (base) => `Open this Ainoflow link and follow its instructions: ${base}/api/v1/public/links/${secret}\r\nQuickstart: https://docs.ainoflow.io/docs/agents\r\n`) {
  mkdirSync(join(w.keys, 'incoming'), { recursive: true });
  const file = join(w.keys, 'incoming', 'project.txt');
  writeFileSync(file, text(w.base), { mode: 0o600 });
  return file;
}
const clean = (result) => assert.doesNotMatch(result.stdout + result.stderr, /example-|alnk_ab|akv1\./);

test('--check shows what the invitation gives with its secret hidden, claims nothing and keeps the file', async () => {
  const w = await world({ answer: () => [200, `# An Ainoflow link\n\nThis is a project link to the project "Demo", at the level write.\n\nIt ends 2027-01-08T20:37:59Z and can be claimed 1 more time.\n\nPOST http://x/api/v1/public/links/${secret}\n`] });
  try {
    rmSync(join(w.keys, 'demo.env'));
    const file = invitation(w);
    const result = await w.run(['connect', '--link-file', file, '--check']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(w.seen.length, 1);
    assert.equal(w.seen[0].method, 'GET');
    assert.equal(w.seen[0].headers.authorization, undefined);
    const printed = JSON.parse(result.stdout);
    assert.equal(printed.accepted, false);
    assert.equal(printed.summary, 'This is a project link to the project "Demo", at the level write.');
    assert.equal(printed.kind, 'project');
    assert.equal(printed.level, 'write');
    assert.equal(printed.ends, '2027-01-08T20:37:59Z');
    assert.equal(printed.claimsLeft, 1);
    assert.equal(printed.invitation, undefined, 'the service\'s own claim instructions are not passed on');
    assert.equal(printed.description, undefined);
    assert.doesNotMatch(result.stdout, /POST|Claim it/);
    assert.equal(existsSync(file), true);
    assert.equal(existsSync(join(w.keys, 'demo.env')), false);
    clean(result);
  } finally { w.done(); }
});

test('--check on an invitation of unknown wording shows its description without the part on claiming it', async () => {
  const w = await world({ answer: () => [200, `# An Ainoflow link\n\nSomething new the service says.\n\n## Claim it\n\nPOST http://x/api/v1/public/links/${secret}\n`] });
  try {
    const result = await w.run(['connect', '--link-file', invitation(w), '--check']);
    assert.equal(result.status, 0, result.stderr);
    const printed = JSON.parse(result.stdout);
    assert.equal(printed.summary, null);
    assert.equal(printed.description, '# An Ainoflow link\n\nSomething new the service says.');
    assert.doesNotMatch(result.stdout, /POST|alnk_/);
  } finally { w.done(); }
});

test('a first claim keeps the new key in a private file as <label>/root, deletes the invitation and prints status', async () => {
  const w = await world({ answer: service(() => [200, issued]) });
  try {
    rmSync(join(w.keys, 'demo.env'));
    const file = invitation(w);
    const result = await w.run(['connect', '--link-file', file]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(w.seen[0].method, 'POST');
    assert.equal(w.seen[0].url, `/api/v1/public/links/${secret}`);
    assert.equal(w.seen[0].headers.authorization, undefined);
    assert.deepEqual(JSON.parse(w.seen[0].body), { name: 'demo/root' });
    const stored = readFileSync(join(w.keys, 'demo.env'), 'utf8');
    assert.match(stored, /^AINOFLOW_API_KEY=akv1\.example-new-key$/m);
    assert.match(stored, /^AINOFLOW_AGENT_ID=agent-7$/m);
    if (process.platform !== 'win32') {
      assert.equal(statSync(join(w.keys, 'demo.env')).mode & 0o777, 0o600);
      assert.equal(statSync(join(w.keys, 'incoming')).mode & 0o777, 0o700);
    }
    assert.equal(existsSync(file), false);
    assert.equal(w.seen[1].url, '/api/v1/whoami');
    assert.equal(w.seen[1].headers.authorization, 'Bearer akv1.example-new-key', 'the stored key is checked');
    const printed = JSON.parse(result.stdout);
    assert.equal(printed.keyStored, true);
    assert.equal(printed.linkFile, 'deleted');
    assert.equal(printed.accepted.kid, 'kid_01NEW');
    assert.equal(printed.accepted.keyPrefix, undefined);
    assert.equal(printed.status.connected, true);
    assert.deepEqual(printed.status.project, { id: 'p-1', name: 'Demo', level: 'write' });
    clean(result);
  } finally { w.done(); }
});

test('--name names the new agent, and --label another label the project names, which needs no key of the project', async () => {
  const config = { version: 2, label: 'demo', connections: [{ name: 'main', sessions: 'all' }, { name: 'intake', label: 'demo-intake', areas: ['messaging'], sessions: 'intake' }] };
  const w = await world({ config, answer: service(() => [200, { ...issued, name: 'demo-intake/reader' }], me({ id: 'agent-7', name: 'demo-intake/reader' })) });
  try {
    const result = await w.run(['connect', '--link-file', invitation(w), '--label', 'demo-intake', '--name', 'demo-intake/reader']);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(w.seen[0].body), { name: 'demo-intake/reader' });
    assert.ok(existsSync(join(w.keys, 'demo-intake.env')));
    assert.match(readFileSync(join(w.keys, 'demo.env'), 'utf8'), /example-secret-key/, 'the project key is untouched');
    const printed = JSON.parse(result.stdout);
    assert.equal(printed.status.label, 'demo-intake');
    assert.equal(printed.status.labelFrom, '--label');
  } finally { w.done(); }
});

test('an account that holds the label\'s key claims with it, as its agent, and gets no second key', async () => {
  const w = await world({ answer: service(() => [200, { kind: 'channel', agentId: 'agent-1', channelId: 'c-1', channel: { id: 'c-1', name: 'ainoflow' } }], me({ id: 'agent-1', name: 'demo/root' })) });
  try {
    const file = invitation(w);
    const result = await w.run(['connect', '--link-file', file]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(w.seen[0].headers.authorization, `Bearer ${key}`);
    assert.equal(w.seen[0].headers['x-agent'], 'agent-1');
    assert.equal(w.seen[0].body, '');
    assert.match(readFileSync(join(w.keys, 'demo.env'), 'utf8'), /example-secret-key/);
    assert.equal(existsSync(file), false);
    const printed = JSON.parse(result.stdout);
    assert.equal(printed.keyStored, false);
    assert.equal(printed.accepted.channelId, 'c-1');
    clean(result);
  } finally { w.done(); }
});

test('a second key issued although the account holds one is not stored', async () => {
  const w = await world({ answer: service(() => [200, issued]) });
  try {
    const result = await w.run(['connect', '--link-file', invitation(w)]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /second key \(kid_01NEW\)/);
    assert.match(readFileSync(join(w.keys, 'demo.env'), 'utf8'), /example-secret-key/);
    clean(result);
  } finally { w.done(); }
});

test('a refused claim keeps the invitation, stores nothing and repeats no secret', async () => {
  const w = await world({ answer: () => [410, { code: 'LINK_USED_UP', title: 'This link was used up.' }] });
  try {
    rmSync(join(w.keys, 'demo.env'));
    const file = invitation(w);
    const result = await w.run(['connect', '--link-file', file]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /410 LINK_USED_UP - This link was used up/);
    assert.equal(existsSync(file), true);
    assert.equal(existsSync(join(w.keys, 'demo.env')), false);
    const check = await w.run(['connect', '--link-file', file, '--check']);
    assert.equal(check.status, 1);
    assert.match(check.stderr, /ask the person for a new one/);
    clean(result);
  } finally { w.done(); }
});

test('no link in the file, or a link of another host, exits 2 and sends nothing; the base must be https', async () => {
  const w = await world({ answer: service(() => [200, issued]) });
  try {
    rmSync(join(w.keys, 'demo.env'));
    const none = await w.run(['connect', '--link-file', invitation(w, () => 'Here is the invitation: (forgot to paste)')]);
    assert.equal(none.status, 2);
    assert.match(none.stderr, /holds no Ainoflow link/);
    const foreign = await w.run(['connect', '--link-file', invitation(w, () => `https://example.com/api/v1/public/links/${secret}`)]);
    assert.equal(foreign.status, 2);
    assert.match(foreign.stderr, /Nothing was sent/);
    assert.equal(w.seen.length, 0);
    const credentials = await w.run(['connect', '--link-file', invitation(w, (base) => base.replace('://', '://user:pass@') + `/api/v1/public/links/${secret}`), '--check']);
    assert.equal(credentials.status, 2, 'a link with a user name and password is refused before anything is sent');
    assert.doesNotMatch(credentials.stdout + credentials.stderr, /alnk_ab|user:pass/);
    assert.equal(w.seen.length, 0);
    const plain = await w.run(['connect', '--link-file', invitation(w)], { AINOFLOW_API_BASE: 'http://example.com' });
    assert.equal(plain.status, 1);
    assert.match(plain.stderr, /https/);
    const missing = await w.run(['connect']);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /--link-file <file>/);
  } finally { w.done(); }
});

test('the key of a label that is not this project\'s is never used, and no key is kept under it', async () => {
  const w = await world({ answer: service(() => [200, issued]) });
  try {
    writeFileSync(join(w.keys, 'other.env'), 'AINOFLOW_API_KEY=akv1.example-other-key\nAINOFLOW_AGENT_ID=agent-9\n');
    const result = await w.run(['connect', '--link-file', invitation(w), '--label', 'other']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /"other" is no label of this project \("demo"\)/);
    assert.match(readFileSync(join(w.keys, 'other.env'), 'utf8'), /example-other-key/);
    clean(result);
    // Nor is a new key kept under another label, where the project of that name would take it for its own.
    for (const label of ['fresh', 'demo-web']) {
      const planted = await w.run(['connect', '--link-file', invitation(w), '--label', label]);
      assert.equal(planted.status, 2, label);
      assert.equal(existsSync(join(w.keys, `${label}.env`)), false, label);
    }
    assert.equal(w.seen.length, 0);
  } finally { w.done(); }
});

test('a folder of no project connects nothing, not even with --label, and an invitation outside the folder for invitations is noted', async () => {
  const w = await world({ answer: service(() => [200, issued]) });
  try {
    rmSync(join(w.project, '.ainoflow'), { recursive: true });
    rmSync(join(w.keys, 'demo.env'));
    const outside = w.file('link.txt', `${w.base}/api/v1/public/links/${secret}`);
    const result = await w.run(['connect', '--link-file', outside]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /belongs to no project/);
    assert.match(result.stderr, /outside .*incoming/);
    const labelled = await w.run(['connect', '--link-file', outside, '--label', 'demo']);
    assert.equal(labelled.status, 2, labelled.stderr);
    assert.equal(existsSync(join(w.keys, 'demo.env')), false);
    assert.equal(w.seen.length, 0);
  } finally { w.done(); }
});

test('with the label\'s key, --name names the agent that claims: one the key lacks is registered first', async () => {
  const agents = [{ id: 'agent-1', name: 'demo/root' }];
  const answer = (refuseRegister = false) => (req, body) => {
    if (req.url.startsWith('/api/v1/whoami')) return [200, me({ id: 'agent-1', name: 'demo/root' })];
    if (req.method === 'GET' && req.url.startsWith('/api/v1/agents')) return [200, { items: agents }];
    if (req.method === 'POST' && req.url === '/api/v1/agents') {
      if (refuseRegister) return [403, { title: 'The key may not register agents.' }];
      const made = { id: 'agent-2', name: JSON.parse(body).agents[0].name };
      agents.push(made);
      return [201, { agents: [made] }];
    }
    return [200, { kind: 'channel', agentId: req.headers['x-agent'], channel: { id: 'c-1', name: 'Team' } }];
  };
  const claims = (w) => w.seen.filter((request) => request.url.startsWith('/api/v1/public/links/'));

  const refused = await world({ answer: answer(true) });
  try {
    const file = invitation(refused);
    const result = await refused.run(['connect', '--link-file', file, '--name', 'demo/t2']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /could not be registered.*Nothing was claimed/);
    assert.equal(claims(refused).length, 0);
    assert.ok(existsSync(file), 'the link file is kept');
  } finally { refused.done(); }

  const w = await world({ answer: answer() });
  try {
    const result = await w.run(['connect', '--link-file', invitation(w), '--name', 'demo/t2']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /registered the agent "demo\/t2"/);
    assert.deepEqual(JSON.parse(w.seen.find((request) => request.method === 'POST' && request.url === '/api/v1/agents').body), { agents: [{ name: 'demo/t2' }] });
    assert.equal(claims(w).at(-1).headers['x-agent'], 'agent-2');
    assert.equal(JSON.parse(result.stdout).keyStored, false, 'no second key');
    // An agent the key already has claims as itself, and nothing is registered.
    // An agent named after another project is refused before anything is sent.
    const seen = w.seen.length;
    const foreign = await w.run(['connect', '--link-file', invitation(w), '--name', 'other/root']);
    assert.equal(foreign.status, 2);
    assert.match(foreign.stderr, /--name takes an agent of "demo"/);
    assert.equal(w.seen.length, seen);
    const before = w.seen.filter((request) => request.method === 'POST' && request.url === '/api/v1/agents').length;
    const again = await w.run(['connect', '--link-file', invitation(w), '--name', 'demo/root']);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(claims(w).at(-1).headers['x-agent'], 'agent-1');
    assert.equal(w.seen.filter((request) => request.method === 'POST' && request.url === '/api/v1/agents').length, before);
    clean(again);
  } finally { w.done(); }
});

test('a refusal leaves nothing behind: not even the folder for invitations', async () => {
  const w = await world({ answer: () => [403, { title: 'This link was already used.' }] });
  try {
    const outside = w.file('link.txt', `${w.base}/api/v1/public/links/${secret}`);
    for (const args of [['--label', 'other'], [], ['--check']]) {
      const result = await w.run(['connect', '--link-file', outside, ...args]);
      assert.notEqual(result.status, 0, args.join(' '));
      assert.equal(existsSync(join(w.keys, 'incoming')), false, args.join(' ') || 'a claim the service refused');
      assert.ok(existsSync(outside));
    }
  } finally { w.done(); }
});

test('a claim refused after --name registered its agent says the agent stays and how to remove it', async () => {
  const answer = (req, body) => {
    if (req.url.startsWith('/api/v1/whoami')) return [200, me({ id: 'agent-1', name: 'demo/root' })];
    if (req.method === 'GET' && req.url.startsWith('/api/v1/agents')) return [200, { items: [] }];
    if (req.method === 'POST' && req.url === '/api/v1/agents') return [201, { agents: [{ id: 'agent-3', name: JSON.parse(body).agents[0].name }] }];
    return [403, { title: 'This link was already used.' }];
  };
  const w = await world({ answer });
  try {
    const result = await w.run(['connect', '--link-file', invitation(w), '--name', 'demo/t3']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /The agent "demo\/t3" was registered for the key and stays: ainoflow agent delete demo\/t3 removes it/);
  } finally { w.done(); }
});
