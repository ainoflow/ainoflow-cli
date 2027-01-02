import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HELPER, READ_COMMANDS, claudeRule, claudeSettings, codexOldServers, codexRules, codexRulesText, detectClients, mcpServers, messagingAllowed, workspace } from '../lib/clients.mjs';
import { Stop } from '../lib/keyfile.mjs';

function folder() {
  const root = mkdtempSync(join(tmpdir(), 'ainoflow-clients-'));
  const ws = workspace(root);
  const put = (file, text) => { mkdirSync(join(root, file, '..'), { recursive: true }); writeFileSync(join(root, file), text); };
  return { root, ws, put, read: (file) => readFileSync(join(root, file), 'utf8'), done: () => rmSync(root, { recursive: true, force: true }) };
}

test('an allow rule is exact for a command without arguments and a prefix for the others', () => {
  assert.equal(claudeRule('whoami'), 'Bash(ainoflow whoami)');
  assert.equal(claudeRule('history'), 'Bash(ainoflow history:*)');
  assert.equal(claudeRule('outgoing --check'), 'Bash(ainoflow outgoing --check:*)');
  const rules = codexRulesText(['whoami', 'outgoing --check']);
  assert.match(rules, /^# ainoflow-connect-project: written by/);
  assert.match(rules, /prefix_rule\(pattern = \["ainoflow", \["whoami"\]\], decision = "allow"\)/);
  assert.match(rules, /prefix_rule\(pattern = \["ainoflow", "outgoing", "--check"\], decision = "allow"\)/);
});

test('Claude Code settings: what setup wanted is added once, what it no longer wants goes, and the rest is kept', () => {
  const f = folder();
  try {
    f.put('.claude/settings.json', JSON.stringify({ permissions: { allow: ['Bash(ls)', claudeRule('send')] }, hooks: { PreToolUse: [{ matcher: 'x', hooks: [{ type: 'command', command: 'node .ainoflow/run.mjs outgoing' }] }] } }));
    claudeSettings(f.ws, { allow: ['whoami'], check: 'ainoflow-messaging', listen: true });
    const settings = JSON.parse(f.read('.claude/settings.json'));
    assert.deepEqual(settings.permissions.allow, ['Bash(ls)', 'Bash(ainoflow whoami)']);
    assert.equal(settings.hooks.PreToolUse.length, 1, 'the first version\'s check is brought up to date, not doubled');
    assert.equal(settings.hooks.PreToolUse[0].matcher, 'mcp__ainoflow-messaging__messaging_(send|create_channel)');
    assert.ok(f.ws.report.updated.some((line) => /PreToolUse/.test(line)));
    claudeSettings(f.ws, { allow: [], check: null, listen: false });
    assert.deepEqual(JSON.parse(f.read('.claude/settings.json')), { permissions: { allow: ['Bash(ls)'] } });
    claudeSettings(workspace(f.root), { allow: [], check: null, listen: false });
    f.put('.claude/settings.json', '{ broken');
    assert.throws(() => claudeSettings(workspace(f.root), { allow: [], check: null, listen: false }), (error) => error instanceof Stop && /not valid JSON/.test(error.message));
  } finally { f.done(); }
});

test('MCP files keep other servers, and one left with nothing is deleted', () => {
  const f = folder();
  try {
    f.put('.ainoflow/old.mcp.json', JSON.stringify({ mcpServers: { 'ainoflow-memory': { type: 'http', url: 'https://m', headersHelper: HELPER } } }));
    f.put('.mcp.json', JSON.stringify({ mcpServers: { tool: { command: 'tool' } } }));
    mcpServers(f.ws, { '.mcp.json': [{ area: 'memory', url: 'https://m', helper: HELPER }] });
    assert.equal(existsSync(join(f.root, '.ainoflow/old.mcp.json')), false);
    assert.deepEqual(Object.keys(JSON.parse(f.read('.mcp.json')).mcpServers), ['tool', 'ainoflow-memory']);
    mcpServers(f.ws, {});
    assert.deepEqual(Object.keys(JSON.parse(f.read('.mcp.json')).mcpServers), ['tool']);
  } finally { f.done(); }
});

test('Codex: the rules file of setup is written, updated and removed, another is left, and the old servers go', () => {
  const f = folder();
  try {
    codexRules(f.ws, READ_COMMANDS);
    assert.equal(f.read('.codex/rules/ainoflow.rules'), codexRulesText(READ_COMMANDS));
    codexRules(f.ws, [...READ_COMMANDS, 'send']);
    assert.ok(messagingAllowed(f.ws));
    codexRules(f.ws, []);
    assert.equal(existsSync(join(f.root, '.codex/rules/ainoflow.rules')), false);
    f.put('.codex/rules/ainoflow.rules', 'prefix_rule(pattern = ["ainoflow"], decision = "allow")\n');
    codexRules(f.ws, READ_COMMANDS);
    assert.equal(f.read('.codex/rules/ainoflow.rules'), 'prefix_rule(pattern = ["ainoflow"], decision = "allow")\n');
    assert.ok(f.ws.report.notes.some((note) => /not the one setup writes/.test(note)));
    f.put('.codex/config.toml', '[mcp_servers.ainoflow-files]\nurl = "https://f"\nhttp_headers_helper = "node .ainoflow/run.mjs headers"\n');
    codexOldServers(f.ws);
    assert.equal(existsSync(join(f.root, '.codex/config.toml')), false, 'a file left empty goes');
  } finally { f.done(); }
});

test('the clients of a project are those it shows, else both', () => {
  const f = folder();
  try {
    assert.deepEqual(detectClients(f.ws), ['claude', 'codex']);
    f.put('CLAUDE.md', '# x\n');
    assert.deepEqual(detectClients(f.ws), ['claude']);
    f.put('AGENTS.md', '# x\n');
    assert.deepEqual(detectClients(f.ws), ['claude', 'codex']);
  } finally { f.done(); }
});

test('a hook entry that also holds a hook of another keeps it when setup takes its own away', () => {
  const f = folder();
  try {
    const listen = 'ainoflow listening || true';
    f.put('.claude/settings.json', JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }, { type: 'command', command: listen }] }] } }));
    claudeSettings(f.ws, { allow: [], check: null, listen: true });
    assert.deepEqual(JSON.parse(f.read('.claude/settings.json')).hooks.Stop, [{ hooks: [{ type: 'command', command: 'echo done' }] }, { hooks: [{ type: 'command', command: listen }] }]);
    claudeSettings(f.ws, { allow: [], check: null, listen: false });
    assert.deepEqual(JSON.parse(f.read('.claude/settings.json')).hooks.Stop, [{ hooks: [{ type: 'command', command: 'echo done' }] }]);
    f.put('.codex/rules/ainoflow.rules', 'prefix_rule(pattern = ["ainoflow", "send"], decision = "allow")\n');
    assert.equal(messagingAllowed(workspace(f.root)), false, 'a rules file of another does not turn on send');
  } finally { f.done(); }
});

test('a settings file keeps its own indentation', () => {
  const f = folder();
  try {
    f.put('.claude/settings.json', '{\n\t"model": "x"\n}\n');
    claudeSettings(f.ws, { allow: ['whoami'], check: null, listen: false });
    assert.match(f.read('.claude/settings.json'), /^\{\n\t"model": "x",\n\t"permissions": \{\n\t\t"allow"/);
  } finally { f.done(); }
});
