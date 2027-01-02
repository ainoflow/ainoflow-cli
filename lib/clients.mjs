// What setup writes into a project for each client, and how remove and doctor find it again (contract sections 5.4,
// 6.2, 7 and 8.3). Each thing setup writes has one exact form, by which it is recognised: setup updates and remove
// takes away only that, and every other setting, hook and server of the project is left as it is.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stop } from './keyfile.mjs';

export const CLIENTS = ['claude', 'codex'];
// The settings call the installed command itself, so nothing in a project needs updating when the command does
// (contract 5.1). The MCP headers command keeps the key in the account's file; the outgoing check turns every failure
// into exit 2, with which Claude Code blocks the call; the listening check is a reminder, so a failure never stops.
export const HELPER = 'ainoflow headers';
export const CHECK = 'ainoflow outgoing || exit 2';
export const LISTEN = 'ainoflow listening || true';
// The forms an earlier setup wrote, through its .ainoflow/run.mjs: recognised as setup's, and rewritten.
const OLD_HELPER = 'node .ainoflow/run.mjs headers';
const OLD_CHECKS = ['node "$CLAUDE_PROJECT_DIR/.ainoflow/run.mjs" outgoing || exit 2', 'node .ainoflow/run.mjs outgoing'];
const OLD_LISTENS = ['node "$CLAUDE_PROJECT_DIR/.ainoflow/run.mjs" listening || true'];
// The first comment line of the .ainoflow/run.mjs an earlier setup wrote.
export const RUN_MARK = 'ainoflow-connect-project: written by';
// The commands that read and change nothing (contract 5.4), and, asked for with --allow messaging, send and ack.
const EXACT = ['status', 'whoami', 'channels', 'doctor'];
export const READ_COMMANDS = ['status', 'whoami', 'channels', 'directory', 'history', 'doctor', 'watch', 'outgoing --check'];
export const MESSAGING_COMMANDS = ['send', 'ack'];
export const claudeRule = (command) => (EXACT.includes(command) ? `Bash(ainoflow ${command})` : `Bash(ainoflow ${command}:*)`);
const OUR_RULES = new Set([...READ_COMMANDS, ...MESSAGING_COMMANDS].map(claudeRule));
const MCP_NAMED = /^\.ainoflow\/[a-z][a-z0-9-]*\.mcp\.json$/;
// A file as Git may check it out on Windows (core.autocrlf), compared with the text setup writes.
export const lf = (text) => text.replace(/\r\n/g, '\n');

// One project's files, and the report of what changed in them.
export function workspace(root) {
  const at = (file) => join(root, ...file.split('/'));
  const report = { added: [], updated: [], removed: [], kept: [], notes: [] };
  // A file is written back with the indentation it had, so setup changes only its own lines.
  const indents = new Map();
  const readJson = (file) => {
    if (!existsSync(at(file))) return null;
    const text = readFileSync(at(file), 'utf8');
    indents.set(file, text.match(/^[ \t]+(?=")/m)?.[0] ?? 2);
    try { return JSON.parse(text); } catch { return stop(`${file} is not valid JSON. Nothing was changed; fix it and run again.`); }
  };
  const writeJson = (file, data) => { mkdirSync(dirname(at(file)), { recursive: true }); writeFileSync(at(file), `${JSON.stringify(data, null, indents.get(file) ?? 2)}\n`); };
  const remove = (file) => { if (existsSync(at(file))) rmSync(at(file)); };
  return { root, at, report, readJson, writeJson, remove };
}

// Claude Code's .claude/settings.json: the allow rules, the outgoing check before the MCP messaging tools and the
// listening check at the end of a turn, each added, updated or taken away as `want` says ({ allow, check, listen }).
export function claudeSettings(ws, want) {
  const file = '.claude/settings.json';
  const before = ws.readJson(file);
  const settings = structuredClone(before ?? {});
  const said = (list, what) => ws.report[list].push(`${file}: ${what}`);

  const allow = settings.permissions?.allow ?? [];
  const rules = want.allow.map(claudeRule);
  const kept = allow.filter((rule) => !OUR_RULES.has(rule) || rules.includes(rule));
  for (const rule of allow.filter((rule) => !kept.includes(rule))) said('removed', `allow rule ${rule}`);
  for (const rule of rules.filter((rule) => !kept.includes(rule))) { kept.push(rule); said('added', `allow rule ${rule}`); }
  if (kept.length) (settings.permissions ??= {}).allow = kept;
  else if (settings.permissions) { delete settings.permissions.allow; if (!Object.keys(settings.permissions).length) delete settings.permissions; }

  // A hook of setup's is its command; an entry that also holds hooks of others keeps those, and only ours goes.
  const hook = (event, command, matcher, olds = []) => {
    const entries = settings.hooks?.[event] ?? [];
    const isOurs = (item) => item?.command === command || olds.includes(item?.command);
    const found = entries.filter((entry) => (entry?.hooks ?? []).some(isOurs));
    const wanted = want[event === 'Stop' ? 'listen' : 'check'];
    const entry = { ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command }] };
    if (wanted && found.length === 1 && JSON.stringify(found[0]) === JSON.stringify(entry)) { said('kept', `${event} hook`); return; }
    const next = entries
      .map((item) => ((item?.hooks ?? []).some(isOurs) ? { ...item, hooks: item.hooks.filter((inner) => !isOurs(inner)) } : item))
      .filter((item) => !Array.isArray(item?.hooks) || item.hooks.length);
    if (wanted) { next.push(entry); said(found.length ? 'updated' : 'added', `${event} hook`); }
    else if (found.length) said('removed', `${event} hook`);
    if (next.length) (settings.hooks ??= {})[event] = next;
    else if (settings.hooks) { delete settings.hooks[event]; if (!Object.keys(settings.hooks).length) delete settings.hooks; }
  };
  hook('PreToolUse', CHECK, want.check ? `mcp__${want.check}__messaging_(send|create_channel)` : undefined, OLD_CHECKS);
  hook('Stop', LISTEN, undefined, OLD_LISTENS);

  if (JSON.stringify(settings) === JSON.stringify(before ?? {})) return;
  if (!Object.keys(settings).length) ws.remove(file); else ws.writeJson(file, settings);
}

// The MCP files setup writes: .mcp.json for the connection every session uses, .ainoflow/<name>.mcp.json for a
// connection of named sessions, and .ainoflow/mcp.json of the first version. A server is setup's when its headers
// come from ainoflow headers, or from the run.mjs of an earlier setup.
export function mcpFiles(ws) {
  const named = existsSync(ws.at('.ainoflow')) ? readdirSync(ws.at('.ainoflow')).map((name) => `.ainoflow/${name}`).filter((file) => MCP_NAMED.test(file)) : [];
  return ['.mcp.json', '.ainoflow/mcp.json', ...named];
}
export const ourServer = (server) => typeof server?.headersHelper === 'string'
  && [HELPER, OLD_HELPER].some((helper) => server.headersHelper === helper || server.headersHelper.startsWith(`${helper} `));

// Brings every MCP file to exactly the servers `want` names ({ file: [{ area, url, helper }] }), beside whatever else
// each holds. A file left with nothing but an empty server list is deleted: it configured nothing.
// A file in `keep` is left as it is: its connection's key could not be read, so what it should hold is not known.
export function mcpServers(ws, want, keep = new Set()) {
  for (const file of new Set([...mcpFiles(ws), ...Object.keys(want)])) {
    if (keep.has(file)) { ws.report.kept.push(`${file}: its connection's key was not read`); continue; }
    const before = ws.readJson(file);
    const data = structuredClone(before ?? {});
    data.mcpServers ??= {};
    const entries = want[file] ?? [];
    for (const [name, server] of Object.entries(data.mcpServers)) {
      if (ourServer(server) && !entries.some((entry) => entry.url === server.url && entry.helper === server.headersHelper)) {
        delete data.mcpServers[name];
        ws.report.removed.push(`${file}: server "${name}"`);
      }
    }
    for (const { area, url, helper } of entries) {
      const same = Object.entries(data.mcpServers).find(([, server]) => server?.url === url);
      if (same) {
        if (same[1].headers?.Authorization || same[1].headers?.authorization) ws.report.notes.push(`${file}: server "${same[0]}" holds a key itself; replace its headers with "headersHelper": "${helper}"`);
        else ws.report.kept.push(`${file}: server "${same[0]}"`);
      } else if (data.mcpServers[`ainoflow-${area}`]) {
        ws.report.notes.push(`${file}: "ainoflow-${area}" has another address, so ${area} is not connected there`);
      } else {
        data.mcpServers[`ainoflow-${area}`] = { type: 'http', url, headersHelper: helper };
        ws.report.added.push(`${file}: server "ainoflow-${area}"`);
      }
    }
    if (JSON.stringify(data) === JSON.stringify(before ?? { mcpServers: {} })) continue;
    if (!Object.keys(data.mcpServers).length && Object.keys(data).length === 1) ws.remove(file);
    else ws.writeJson(file, data);
  }
}

// The MCP servers the first version wrote into .codex/config.toml, taken away exactly as they were written: Codex
// gets no MCP settings from this version (contract section 7), only commands.
export function codexOldServers(ws) {
  const file = '.codex/config.toml';
  if (!existsSync(ws.at(file))) return;
  const before = readFileSync(ws.at(file), 'utf8');
  const block = /(?:\r?\n)?\[mcp_servers\.(ainoflow-[a-z]+)\]\r?\nurl = "[^"\r\n]*"\r?\nhttp_headers_helper = "node \.ainoflow\/run\.mjs headers"\r?\n?/g;
  const names = [...before.matchAll(block)].map((match) => match[1]);
  if (!names.length) return;
  const text = before.replace(block, '\n').replace(/^\s+/, '').replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '\n');
  for (const name of names) ws.report.removed.push(`${file}: server "${name}"`);
  if (text.trim()) writeFileSync(ws.at(file), text); else ws.remove(file);
}

// The clients of a project when the config names none: Claude Code where it has its folder or CLAUDE.md, Codex where
// it has its folder or AGENTS.md; both when neither shows. The signs say what they were found by.
export const SIGNS = { claude: ['.claude', 'CLAUDE.md'], codex: ['.codex', 'AGENTS.md'] };
export const clientSigns = (ws) => Object.values(SIGNS).flat().filter((sign) => existsSync(ws.at(sign)));
export function detectClients(ws) {
  const found = CLIENTS.filter((client) => SIGNS[client].some((sign) => existsSync(ws.at(sign))));
  return found.length ? found : [...CLIENTS];
}

// Codex's allow rules: a rules file of setup's own in .codex/rules, read once the project is trusted. Codex runs an
// allowed command outside its sandbox without asking, and a compound command is checked part by part.
export const CODEX_RULES = '.codex/rules/ainoflow.rules';
export const RULES_MARK = '# ainoflow-connect-project: written by `ainoflow setup`, which replaces it; `ainoflow remove` takes it away.';
export function codexRulesText(commands) {
  const words = commands.filter((command) => !command.includes(' '));
  const lines = [RULES_MARK, '# The ainoflow commands that read and change nothing, and those the owner allowed, run without asking.'];
  lines.push(`prefix_rule(pattern = ["ainoflow", [${words.map((word) => `"${word}"`).join(', ')}]], decision = "allow")`);
  for (const command of commands.filter((command) => command.includes(' '))) {
    lines.push(`prefix_rule(pattern = [${['ainoflow', ...command.split(' ')].map((word) => `"${word}"`).join(', ')}], decision = "allow")`);
  }
  return `${lines.join('\n')}\n`;
}
export function codexRules(ws, commands) {
  const text = existsSync(ws.at(CODEX_RULES)) ? readFileSync(ws.at(CODEX_RULES), 'utf8') : null;
  if (text !== null && !text.startsWith(RULES_MARK)) { ws.report.notes.push(`${CODEX_RULES} is not the one setup writes, so it was left as it is`); return; }
  if (!commands.length) { if (text !== null) { ws.remove(CODEX_RULES); ws.report.removed.push(CODEX_RULES); } return; }
  const wanted = codexRulesText(commands);
  if (text !== null && lf(text) === wanted) { ws.report.kept.push(CODEX_RULES); return; }
  mkdirSync(dirname(ws.at(CODEX_RULES)), { recursive: true });
  writeFileSync(ws.at(CODEX_RULES), wanted);
  ws.report[text === null ? 'added' : 'updated'].push(CODEX_RULES);
}
// Whether the owner allowed send and ack before: setup keeps that choice until --allow says otherwise.
export function messagingAllowed(ws) {
  const settings = ws.readJson('.claude/settings.json');
  const rules = existsSync(ws.at(CODEX_RULES)) ? readFileSync(ws.at(CODEX_RULES), 'utf8') : '';
  return (settings?.permissions?.allow ?? []).includes(claudeRule('send')) || (rules.startsWith(RULES_MARK) && /"send"/.test(rules));
}
