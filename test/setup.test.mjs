import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { commandOnPath, key, world } from './world.fixture.mjs';

const mcp = (area) => `https://mcp.example.test/mcp/v1/${area}`;
const AREAS = ['messaging', 'memory', 'storage', 'files', 'inbox'].map((area) => ({ area, mcp: mcp(area) }));
const HELPER = 'ainoflow headers';
const OLD_HELPER = 'node .ainoflow/run.mjs headers';
const READ_RULES = ['Bash(ainoflow status)', 'Bash(ainoflow whoami)', 'Bash(ainoflow channels)', 'Bash(ainoflow directory:*)', 'Bash(ainoflow history:*)', 'Bash(ainoflow doctor)', 'Bash(ainoflow watch:*)', 'Bash(ainoflow outgoing --check:*)'];
const mailKey = 'akv1.example-mail-key';

// A project in a Git repository whose origin names the label demo, with no Ainoflow settings yet, and a whoami
// stand-in that answers each key of the account with its level and projects.
async function project({ level = 'write', mailProjects = [{ id: 'm', name: 'Mailbox', level: 'read', isHome: true }] } = {}) {
  const who = {
    [`Bearer ${key}`]: { kid: 'kid-main', agent: { id: 'agent-1', name: 'demo/root' }, projects: [{ id: 'p', name: 'Demo', level, isHome: true }], areas: AREAS },
    [`Bearer ${mailKey}`]: { kid: 'kid-mail', agent: { id: 'agent-m', name: 'demo-intake/root' }, projects: mailProjects, areas: AREAS },
  };
  const w = await world({ answer: (req) => (who[req.headers.authorization] ? [200, who[req.headers.authorization]] : [401, { title: 'unknown key' }]) });
  rmSync(join(w.project, '.ainoflow'), { recursive: true });
  const gitIn = (...args) => assert.equal(spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'init.defaultBranch=main', ...args], { cwd: w.project }).status, 0, args.join(' '));
  gitIn('init', '-q');
  gitIn('remote', 'add', 'origin', 'https://example.com/team/demo.git');
  gitIn('commit', '-q', '--allow-empty', '-m', 'first');
  const at = (...parts) => join(w.project, ...parts);
  const read = (...parts) => readFileSync(at(...parts), 'utf8');
  const json = (...parts) => JSON.parse(read(...parts));
  const put = (file, value) => { mkdirSync(dirname(at(file)), { recursive: true }); writeFileSync(at(file), typeof value === 'string' ? value : JSON.stringify(value)); };
  const setup = async (...args) => {
    const result = await w.run(['setup', ...args]);
    return { ...result, out: result.status === 0 ? JSON.parse(result.stdout) : null };
  };
  const mailbox = () => writeFileSync(join(w.keys, 'demo-intake.env'), `AINOFLOW_API_KEY=${mailKey}\nAINOFLOW_AGENT_ID=agent-m\n`);
  return { ...w, gitIn, at, read, json, put, setup, mailbox };
}

test('a fresh project gets config format 2, the card, allow rules and the listening check, says what it did, and no key', async () => {
  const w = await project();
  try {
    const result = await w.setup();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(w.json('.ainoflow', 'config.json'), { version: 2, connections: [{ name: 'main', areas: 'all', sessions: 'all' }] });
    assert.equal(existsSync(w.at('.ainoflow', 'run.mjs')), false, 'the settings call ainoflow itself');
    assert.match(w.read('.ainoflow', 'card.md'), /# Agent card of demo/);
    const settings = w.json('.claude', 'settings.json');
    assert.deepEqual(settings.permissions.allow, READ_RULES);
    assert.deepEqual(settings.hooks, { Stop: [{ hooks: [{ type: 'command', command: 'ainoflow listening || true' }] }] }, 'no outgoing check without MCP');
    assert.equal(existsSync(w.at('.mcp.json')), false);
    const rules = w.read('.codex', 'rules', 'ainoflow.rules');
    assert.match(rules, /prefix_rule\(pattern = \["ainoflow", \["status", "whoami", "channels", "directory", "history", "doctor", "watch"\]\], decision = "allow"\)/);
    assert.match(rules, /\["ainoflow", "outgoing", "--check"\]/);
    const { out } = result;
    assert.equal(out.label, 'demo');
    assert.equal(out.labelFrom, 'origin');
    assert.equal(out.configured, false);
    assert.deepEqual(out.clients, ['claude', 'codex'], 'neither client shows, so both');
    assert.ok(out.added.includes('.ainoflow/config.json'));
    assert.ok(out.notes.some((note) => /"main" gives every session/.test(note)), 'the default is said before it is committed');
    assert.match(out.next[0], /Commit \.ainoflow\//);
    for (const file of ['.ainoflow/config.json', '.claude/settings.json', '.codex/rules/ainoflow.rules']) assert.doesNotMatch(w.read(file), /akv1|example-secret/);
    assert.doesNotMatch(result.stdout + result.stderr, /example-secret/);

    const again = await w.setup();
    assert.deepEqual(again.out.added, []);
    assert.deepEqual(again.out.updated, []);
    assert.ok(again.out.kept.includes('.ainoflow/config.json'));
  } finally { w.done(); }
});

test('--mcp writes the servers of the connection every session uses and the outgoing check; --no-mcp takes them away again', async () => {
  const w = await project();
  try {
    const on = await w.setup('--mcp', '--clients', 'claude');
    assert.equal(on.status, 0, on.stderr);
    assert.deepEqual(w.json('.mcp.json').mcpServers, Object.fromEntries(['messaging', 'memory', 'storage', 'files'].map((area) => [`ainoflow-${area}`, { type: 'http', url: mcp(area), headersHelper: HELPER }])), 'no inbox: "all" leaves mail out');
    assert.deepEqual(w.json('.claude', 'settings.json').hooks.PreToolUse, [{ matcher: 'mcp__ainoflow-messaging__messaging_(send|create_channel)', hooks: [{ type: 'command', command: 'ainoflow outgoing || exit 2' }] }]);
    assert.equal(existsSync(w.at('.codex', 'rules', 'ainoflow.rules')), false, 'Codex was not chosen');
    assert.equal(w.json('.ainoflow', 'config.json').mcp, true);
    const off = await w.setup('--no-mcp');
    assert.equal(off.status, 0, off.stderr);
    assert.equal(existsSync(w.at('.mcp.json')), false);
    assert.equal(w.json('.claude', 'settings.json').hooks.PreToolUse, undefined);
    assert.ok(w.json('.claude', 'settings.json').hooks.Stop, 'the listening check stays');
  } finally { w.done(); }
});

test('a connection of named sessions gets a server file of its own, and an untrusted key that reaches the project is named', async () => {
  const w = await project({ mailProjects: [{ id: 'm', name: 'Mailbox', level: 'read', isHome: true }, { id: 'p', name: 'Demo', level: 'read' }] });
  try {
    w.put('.ainoflow/config.json', { version: 2, connections: [{ name: 'main', areas: ['memory'], sessions: 'all' }, { name: 'intake', label: 'demo-intake', areas: ['inbox'], sessions: 'intake', untrusted: true }] });
    w.mailbox();
    const early = await w.setup('--clients', 'claude');
    assert.ok(early.out.notes.some((note) => /names the label "demo-intake", which counts once .* committed/.test(note)));
    assert.ok(!w.seen.some((request) => request.headers.authorization === `Bearer ${mailKey}`), 'the key of a label not yet the project\'s is not read');
    rmSync(join(w.keys, 'demo-intake.env'));
    w.gitIn('add', '.ainoflow/config.json');
    w.gitIn('commit', '-qm', 'config');
    const missing = await w.setup('--mcp');
    assert.equal(missing.status, 0, missing.stderr);
    assert.ok(missing.out.notes.some((note) => /holds no key for "demo-intake"/.test(note)));
    assert.equal(existsSync(w.at('.ainoflow', 'intake.mcp.json')), false);
    w.mailbox();
    const result = await w.setup();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(w.json('.ainoflow', 'intake.mcp.json').mcpServers, { 'ainoflow-inbox': { type: 'http', url: mcp('inbox'), headersHelper: `${HELPER} demo-intake` } });
    assert.deepEqual(Object.keys(w.json('.mcp.json').mcpServers), ['ainoflow-memory']);
    assert.ok(result.out.next.some((line) => line.includes('claude --mcp-config .ainoflow/intake.mcp.json --strict-mcp-config')));
    assert.ok(result.out.notes.some((note) => /untrusted, but the key of "demo-intake" reaches projects/.test(note)));
    assert.equal(w.json('.claude', 'settings.json').hooks, undefined, 'no connection has messaging');
  } finally { w.done(); }
});

test('--allow messaging adds send and ack for both clients and stays until --allow read', async () => {
  const w = await project();
  try {
    assert.equal((await w.setup('--allow', 'messaging')).status, 0);
    const rules = () => w.json('.claude', 'settings.json').permissions.allow;
    assert.deepEqual(rules(), [...READ_RULES, 'Bash(ainoflow send:*)', 'Bash(ainoflow ack:*)']);
    assert.match(w.read('.codex', 'rules', 'ainoflow.rules'), /"send", "ack"/);
    assert.equal((await w.setup()).status, 0);
    assert.ok(rules().includes('Bash(ainoflow send:*)'), 'a later setup keeps the choice');
    assert.equal((await w.setup('--allow', 'read')).status, 0);
    assert.deepEqual(rules(), READ_RULES);
    assert.doesNotMatch(w.read('.codex', 'rules', 'ainoflow.rules'), /"send"/);
    assert.equal((await w.setup('--allow', 'everything')).status, 1);
  } finally { w.done(); }
});

test('a file of the first version moves to format 2 without widening access, and the servers it had move or go', async () => {
  const w = await project();
  try {
    w.put('.ainoflow/config.json', { label: 'demo', features: ['chat'], servers: 'opt-in' });
    w.put('.ainoflow/mcp.json', { mcpServers: { 'ainoflow-messaging': { type: 'http', url: mcp('messaging'), headersHelper: OLD_HELPER } } });
    w.put('.codex/config.toml', `model = "o4"\n\n[mcp_servers.ainoflow-messaging]\nurl = "${mcp('messaging')}"\nhttp_headers_helper = "${OLD_HELPER}"\n`);
    w.put('.ainoflow/run.mjs', '#!/usr/bin/env node\n// ainoflow-connect-project: written by `ainoflow setup`, which replaces it. Keep it under Git.\n');
    w.put('.claude/settings.json', { hooks: { PreToolUse: [{ matcher: 'mcp__ainoflow-messaging__messaging_(send|create_channel)', hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.ainoflow/run.mjs" outgoing || exit 2' }] }], Stop: [{ hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.ainoflow/run.mjs" listening || true' }] }] } });
    const result = await w.setup('--clients', 'claude,codex');
    assert.equal(result.status, 0, result.stderr);
    const config = w.json('.ainoflow', 'config.json');
    assert.equal(config.version, 2);
    assert.deepEqual(config.connections, [{ name: 'chat', label: 'demo', areas: ['messaging'], sessions: 'chat' }], 'no connection for every session');
    assert.equal(config.mcp, true);
    assert.equal(existsSync(w.at('.ainoflow', 'mcp.json')), false);
    assert.deepEqual(w.json('.ainoflow', 'chat.mcp.json').mcpServers, { 'ainoflow-messaging': { type: 'http', url: mcp('messaging'), headersHelper: HELPER } });
    assert.equal(existsSync(w.at('.mcp.json')), false);
    assert.equal(existsSync(w.at('.ainoflow', 'run.mjs')), false, 'the earlier setup\'s launcher goes');
    const hooks = w.json('.claude', 'settings.json').hooks;
    assert.deepEqual([hooks.PreToolUse.map((entry) => entry.hooks[0].command), hooks.Stop.map((entry) => entry.hooks[0].command)], [['ainoflow outgoing || exit 2'], ['ainoflow listening || true']], 'its hooks are rewritten, not doubled');
    assert.equal(w.read('.codex', 'config.toml'), 'model = "o4"\n', 'what setup wrote goes, the rest stays');
    assert.ok(result.out.updated.includes('.ainoflow/config.json (moved to format 2)'));
  } finally { w.done(); }
});

test('what setup did not write stays: other rules, hooks, servers, a server at the same address, and a run.mjs of another', async () => {
  const w = await project();
  try {
    w.put('.claude/settings.json', { permissions: { allow: ['Bash(npm test)'], deny: ['Bash(rm *)'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] }, model: 'x' });
    w.put('.mcp.json', { mcpServers: { tool: { type: 'stdio', command: 'tool' }, mine: { type: 'http', url: mcp('memory'), headersHelper: 'my-helper' } } });
    w.put('.ainoflow/run.mjs', '// my own runner\n');
    const result = await w.setup('--mcp', '--clients', 'claude');
    assert.equal(result.status, 0, result.stderr);
    const settings = w.json('.claude', 'settings.json');
    assert.deepEqual(settings.permissions, { allow: ['Bash(npm test)', ...READ_RULES], deny: ['Bash(rm *)'] });
    assert.equal(settings.model, 'x');
    assert.equal(settings.hooks.Stop.length, 2);
    const servers = w.json('.mcp.json').mcpServers;
    assert.deepEqual(servers.tool, { type: 'stdio', command: 'tool' });
    assert.ok(servers.mine && !servers['ainoflow-memory'], 'a server at the same address is kept under its name');
    assert.equal(w.read('.ainoflow', 'run.mjs'), '// my own runner\n');
    assert.ok(result.out.notes.some((note) => /run\.mjs was not written by setup/.test(note)));

    const removed = await w.run(['remove']);
    assert.equal(removed.status, 0, removed.stderr);
    assert.deepEqual(w.json('.claude', 'settings.json'), { permissions: { allow: ['Bash(npm test)'], deny: ['Bash(rm *)'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] }, model: 'x' });
    assert.deepEqual(Object.keys(w.json('.mcp.json').mcpServers), ['tool', 'mine']);
    assert.equal(existsSync(w.at('.ainoflow', 'config.json')), false);
    assert.equal(existsSync(w.at('.ainoflow', 'card.md')), false, 'an unfilled card goes');
    assert.equal(w.read('.ainoflow', 'run.mjs'), '// my own runner\n');
    assert.ok(existsSync(join(w.keys, 'demo.env')), 'the key stays');
  } finally { w.done(); }
});

test('remove takes away all of a setup and keeps a card the owner filled', async () => {
  const w = await project();
  try {
    assert.equal((await w.setup('--mcp')).status, 0);
    writeFileSync(w.at('.ainoflow', 'card.md'), '# Agent card of demo\n\nResponsible for the shop.\n');
    const removed = await w.run(['remove']);
    assert.equal(removed.status, 0, removed.stderr);
    for (const file of ['.ainoflow/config.json', '.mcp.json', '.claude/settings.json', '.codex/rules/ainoflow.rules']) assert.equal(existsSync(w.at(file)), false, file);
    assert.ok(existsSync(w.at('.ainoflow', 'card.md')));
    assert.match(JSON.parse(removed.stdout).kept.join('\n'), /card\.md: filled in with the owner/);
  } finally { w.done(); }
});

test('setup refuses what it cannot do and changes nothing: no key, a label, the first version\'s flags, unknown clients', async () => {
  const w = await project();
  try {
    rmSync(join(w.keys, 'demo.env'));
    const nokey = await w.setup();
    assert.equal(nokey.status, 1);
    assert.match(nokey.stderr, /holds no Ainoflow key for "demo" yet/);
    assert.equal(existsSync(w.at('.ainoflow')), false, 'nothing was written');
    for (const [args, pattern] of [[['demo'], /takes no label/], [['--features', 'chat'], /first version's setup.*connection add/], [['--inbox', 'x'], /connection add inbox/], [['--clients', 'vim'], /--clients takes/], [['--mcp', '--no-mcp'], /not both/]]) {
      const result = await w.setup(...args);
      assert.equal(result.status, 1, args.join(' '));
      assert.match(result.stderr, pattern);
    }
    assert.equal(existsSync(w.at('.ainoflow')), false);
  } finally { w.done(); }
});

test('the clients shown in the project are the default, and a client left out loses only what setup wrote for it', async () => {
  const w = await project();
  try {
    mkdirSync(w.at('.codex'));
    const result = await w.setup();
    assert.deepEqual(result.out.clients, ['codex']);
    assert.equal(existsSync(w.at('.claude', 'settings.json')), false);
    assert.ok(existsSync(w.at('.codex', 'rules', 'ainoflow.rules')));
    assert.equal((await w.setup('--clients', 'claude')).status, 0);
    assert.equal(existsSync(w.at('.codex', 'rules', 'ainoflow.rules')), false);
    assert.deepEqual(w.json('.ainoflow', 'config.json').clients, ['claude']);
  } finally { w.done(); }
});

// The hook command as Claude Code runs it, through a shell, from a subfolder of the project. bash is named by its
// full path, because the hook runs with a PATH of only Node's folder and bash's, where no installed command lies; on
// Windows that is the bash of Git, not the launcher of WSL in System32.
const bash = (process.env.PATH ?? process.env.Path ?? '').split(delimiter).filter(Boolean)
  .filter((dir) => process.platform !== 'win32' || !/\\(System32|WindowsApps)(\\|$)/i.test(dir))
  .map((dir) => join(dir, process.platform === 'win32' ? 'bash.exe' : 'bash'))
  .find((candidate) => existsSync(candidate) && spawnSync(candidate, ['-c', 'exit 0']).status === 0);
test('the outgoing hook blocks a private name from a subfolder, and blocks everything when the check cannot run', { skip: !bash && 'no bash' }, async () => {
  const w = await project();
  try {
    assert.equal((await w.setup('--mcp', '--clients', 'claude')).status, 0);
    w.gitIn('add', '.ainoflow/config.json');
    w.gitIn('commit', '-qm', 'config');
    writeFileSync(join(w.keys, 'demo.names'), 'North Star Bakery\n');
    mkdirSync(w.at('src', 'deep'), { recursive: true });
    const command = w.json('.claude', 'settings.json').hooks.PreToolUse[0].hooks[0].command;
    const call = (body) => JSON.stringify({ tool_name: 'mcp__ainoflow-messaging__messaging_send', tool_input: { body } });
    let bin = commandOnPath(w.dir);
    const hook = (input, cwd = w.at('src', 'deep')) => spawnSync(bash, ['-c', command], { cwd, input, encoding: 'utf8', env: { ...process.env, AINOFLOW_KEY_DIR: w.keys, PATH: [bin, dirname(process.execPath), dirname(bash)].join(delimiter) } });
    const denied = hook(call('North Star Bakery wants a quote'));
    assert.equal(denied.status, 0, denied.stderr);
    assert.equal(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision, 'deny');
    const clean = hook(call('The release is ready'));
    assert.equal(clean.status, 0, clean.stderr);
    assert.equal(clean.stdout, '');
    bin = join(w.dir, 'empty');
    assert.equal(hook(call('The release is ready')).status, 2, 'no installed command blocks the call');
  } finally { w.done(); }
});

test('a connection whose key this account lacks keeps the server file setup wrote for it, and its messaging keeps the hooks', async () => {
  const w = await project();
  try {
    w.put('.ainoflow/config.json', { version: 2, connections: [{ name: 'main', areas: ['memory'], sessions: 'all' }, { name: 'chat', label: 'demo-intake', areas: ['messaging'], sessions: 'chat' }], mcp: true, clients: ['claude'] });
    w.gitIn('add', '.ainoflow/config.json');
    w.gitIn('commit', '-qm', 'config');
    const kept = { mcpServers: { 'ainoflow-messaging': { type: 'http', url: mcp('messaging'), headersHelper: `${HELPER} demo-intake` } } };
    w.put('.ainoflow/chat.mcp.json', kept);
    const result = await w.setup();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(w.json('.ainoflow', 'chat.mcp.json'), kept, 'another account without that key does not delete it');
    assert.ok(result.out.kept.some((line) => /chat\.mcp\.json: its connection's key was not read/.test(line)));
    const hooks = w.json('.claude', 'settings.json').hooks;
    assert.ok(hooks.Stop && hooks.PreToolUse, 'the connection still has messaging');
  } finally { w.done(); }
});

test('remove keeps a config that holds the owner\'s choices, and a broken settings file stops setup before any write', async () => {
  const w = await project();
  try {
    assert.equal((await w.setup()).status, 0);
    w.put('.ainoflow/config.json', { version: 2, connections: [{ name: 'main', areas: 'all', sessions: 'all' }], policy: { names: 'optional' }, wake: { agents: ['demo/root'] } });
    const removed = await w.run(['remove']);
    assert.equal(removed.status, 0, removed.stderr);
    assert.ok(existsSync(w.at('.ainoflow', 'config.json')));
    assert.match(JSON.parse(removed.stdout).kept.join('\n'), /config\.json: holds the owner's wake, policy/);
  } finally { w.done(); }
  const broken = await project();
  try {
    broken.put('.claude/settings.json', '{ not json');
    const result = await broken.setup();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /\.claude\/settings\.json is not valid JSON\. Nothing was changed/);
    assert.equal(existsSync(broken.at('.ainoflow')), false, 'no config, run.mjs or card was written');
  } finally { broken.done(); }
});

test('setup says by what it found the clients, and how to choose them', async () => {
  const w = await project();
  try {
    w.put('AGENTS.md', '# agents\n');
    const result = await w.setup();
    assert.deepEqual(result.out.clients, ['codex']);
    assert.ok(result.out.next.some((line) => /found by AGENTS\.md: codex\. Choose them with --clients claude,codex/.test(line)), JSON.stringify(result.out.next));
    const chosen = await w.setup('--clients', 'claude,codex');
    assert.ok(!chosen.out.next.some((line) => /found by/.test(line)), 'a choice in the config needs no guess');
  } finally { w.done(); }
});
