// ainoflow setup [--clients <claude,codex>] [--mcp | --no-mcp] [--allow messaging | --allow read]
// ainoflow remove
// setup connects this project to Ainoflow once this account holds its key (ainoflow connect), in configuration format
// 2 (contract section 6). It adds what is missing, updates only what it wrote itself, and prints what it added,
// updated, removed and kept, and the policy in force:
//   .ainoflow/config.json   the connections (ainoflow connection add|remove changes them), clients and mcp; a file of
//                           the first version is moved to format 2 without widening access
//   .ainoflow/run.mjs       one fixed command for hooks and MCP headers, whichever tool runs them
//   .ainoflow/card.md       the agent card, from the template, to be filled with the owner
//   Claude Code             .claude/settings.json: allow rules for the commands that read and change nothing, the
//                           listening check at the end of a turn, and with MCP the outgoing check before its
//                           messaging tools; with --mcp, .mcp.json for the connection every session uses and
//                           .ainoflow/<connection>.mcp.json for one of named sessions
//   Codex                   .codex/rules/ainoflow.rules: the same allow rules; no MCP settings, and the servers the
//                           first version wrote into .codex/config.toml are taken away
// --allow messaging also allows send and ack, which check themselves; --allow read goes back to reading only; without
// it, the choice made before stays. --clients defaults to the config's list, else the clients the project shows.
// Until .ainoflow/config.json is committed, nothing changes at the service (contract section 5.6): commit .ainoflow/.
// remove takes away only what setup wrote, and leaves the account's key file.
import { existsSync, readdirSync, readFileSync, rmdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { print } from './client.mjs';
import {
  CLIENTS, HELPER, MESSAGING_COMMANDS, READ_COMMANDS, claudeSettings, clientSigns, codexOldServers, codexRules,
  detectClients, lf, mcpFiles, mcpServers, messagingAllowed, workspace,
} from './clients.mjs';
import { areasOf, committedPolicy, editableConfig, effectivePolicy, normalize, saveConfig } from './config.mjs';
import { keyFilePath, namesFilePath, readKeyFile, stop, whoami } from './keyfile.mjs';
import { findProject } from './project.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const MARK = 'ainoflow-connect-project: written by';
const RANK = ['chat', 'read', 'write', 'admin'];
// The lowest level of a key that reaches each area.
const LEVEL_OF = { messaging: 'chat', memory: 'read', storage: 'read', files: 'read', inbox: 'read' };
const FORMAT_1 = { features: 'connection add|remove', servers: 'connection add|remove and --mcp', inbox: 'connection add inbox --label <label> --areas inbox --untrusted', 'no-inbox': 'connection remove inbox', dir: 'running setup in the project\'s folder', 'no-claude': '--clients', 'no-codex': '--clients' };
const card = (label) => readFileSync(join(here, 'templates', 'agent-card.md'), 'utf8').replaceAll('<project>', label);
const RUN = () => readFileSync(join(here, 'project-run.mjs'), 'utf8');

export async function run(command, args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    clients: { type: 'string' }, mcp: { type: 'boolean' }, 'no-mcp': { type: 'boolean' }, allow: { type: 'string' },
    ...Object.fromEntries(Object.keys(FORMAT_1).map((name) => [name, { type: ['features', 'servers', 'inbox', 'dir'].includes(name) ? 'string' : 'boolean' }])),
  } });
  const old = Object.keys(FORMAT_1).find((name) => values[name] !== undefined);
  if (old) stop(`--${old} belongs to the first version's setup. Now it is ${FORMAT_1[old]}.`);
  if (positionals.length) stop(`${command} takes no label: the label is the project's (ainoflow status shows it).`);
  const project = findProject();
  for (const note of project.notes) console.error(`note: ${note}`);
  if (!project.label) stop(project.problem);
  const ws = workspace(project.root);
  return command === 'remove' ? remove(project, ws) : setup(project, ws, values);
}

async function setup(project, ws, values) {
  const { label } = project;
  const config = editableConfig(project);
  const fresh = !project.config;
  if (values.clients !== undefined) {
    const clients = [...new Set(values.clients.split(',').map((name) => name.trim()).filter(Boolean))];
    if (clients.some((name) => !CLIENTS.includes(name))) stop(`--clients takes some of ${CLIENTS.join(', ')}.`);
    config.clients = clients;
  }
  if (values.mcp && values['no-mcp']) stop('Give --mcp or --no-mcp, not both.');
  if (values.mcp) config.mcp = true;
  if (values['no-mcp']) config.mcp = false;
  if (values.allow !== undefined && !['messaging', 'read'].includes(values.allow)) stop('--allow takes messaging, or read to allow reading only.');
  const settings = normalize({ ...config, label: config.label ?? label });
  const clients = config.clients ?? detectClients(ws);
  const signs = clientSigns(ws); // before setup writes a folder of its own

  const stored = readKeyFile(keyFilePath(label));
  if (!stored) stop(`This account holds no Ainoflow key for "${label}" yet: accept a project invitation first with ainoflow connect. Nothing was changed.`);
  const mine = await whoami(stored);
  const keys = { [label]: mine };
  for (const connection of settings.connections) {
    if (keys[connection.label] !== undefined) continue;
    // Only a label of the project is read: one the working tree names alone counts once committed.
    if (!project.labels.has(connection.label)) {
      keys[connection.label] = null;
      ws.report.notes.push(`connection "${connection.name}" names the label "${connection.label}", which counts once .ainoflow/config.json is committed; its key is not read before, so run setup again then`);
      continue;
    }
    const other = readKeyFile(keyFilePath(connection.label));
    keys[connection.label] = other ? await whoami(other) : null;
    if (!other) ws.report.notes.push(`connection "${connection.name}": this account holds no key for "${connection.label}"; accept its invitation with ainoflow connect --label ${connection.label} once .ainoflow/config.json is committed`);
  }

  // What each connection reaches: its areas that its key's level allows, at the addresses whoami names.
  const mcp = {};
  const keep = new Set();
  let messagingOnMcp = false;
  let messaging = false;
  const claude = clients.includes('claude');
  const mineProjects = new Set((mine.projects ?? []).map((entry) => entry.id));
  for (const connection of settings.connections) {
    const me = keys[connection.label];
    const file = connection.sessions === 'all' ? '.mcp.json' : `.ainoflow/${connection.name}.mcp.json`;
    if (!me) {
      // Its key was not read, so what it reaches is not known: what setup wrote for it earlier stays.
      if (areasOf(connection).includes('messaging')) { messaging = true; if (settings.mcp && claude) messagingOnMcp = true; }
      if (settings.mcp && claude) keep.add(file);
      continue;
    }
    const level = me.projects?.find((entry) => entry.isHome)?.level;
    const areas = areasOf(connection).filter((area) => RANK.indexOf(level) >= RANK.indexOf(LEVEL_OF[area]));
    const low = areasOf(connection).filter((area) => !areas.includes(area));
    if (low.length) ws.report.notes.push(`connection "${connection.name}": the key of "${connection.label}" is at level ${level}, too low for ${low.join(', ')}`);
    if (areas.includes('messaging')) messaging = true;
    if (connection.untrusted && connection.label !== label && (me.projects ?? []).some((entry) => mineProjects.has(entry.id))) {
      ws.report.notes.push(`connection "${connection.name}" is untrusted, but the key of "${connection.label}" reaches projects of the key of "${label}" too: give it a key of a project of its own (contract section 8.4)`);
    }
    if (!settings.mcp || !claude) continue;
    const helper = connection.label === label ? HELPER : `${HELPER} ${connection.label}`;
    mcp[file] = areas.map((area) => ({ area, url: me.areas?.find((entry) => entry.area === area)?.mcp, helper })).filter((entry) => entry.url);
    if (areas.includes('messaging')) messagingOnMcp = true;
  }

  // Every file setup edits is read before the first write, so a broken one stops setup with nothing changed.
  ws.readJson('.claude/settings.json');
  for (const file of mcpFiles(ws)) ws.readJson(file);
  const before = project.config ? JSON.stringify(project.config) : null;
  if (JSON.stringify(config) !== before) {
    saveConfig(project, config);
    ws.report[fresh ? 'added' : 'updated'].push(`.ainoflow/config.json${project.config && project.config.version !== 2 ? ' (moved to format 2)' : ''}`);
  } else ws.report.kept.push('.ainoflow/config.json');
  if (fresh) ws.report.notes.push(`the connection "main" gives every session of this project every area the key of "${label}" allows; narrow it with ainoflow connection add|remove before committing`);
  const runText = RUN();
  if (!existsSync(ws.at('.ainoflow/run.mjs'))) { write(ws, '.ainoflow/run.mjs', runText); ws.report.added.push('.ainoflow/run.mjs'); }
  else if (lf(readFileSync(ws.at('.ainoflow/run.mjs'), 'utf8')) === runText) ws.report.kept.push('.ainoflow/run.mjs');
  else if (readFileSync(ws.at('.ainoflow/run.mjs'), 'utf8').includes(MARK)) { write(ws, '.ainoflow/run.mjs', runText); ws.report.updated.push('.ainoflow/run.mjs'); }
  else ws.report.notes.push('.ainoflow/run.mjs is not the one setup writes, so it was left as it is');
  if (!existsSync(ws.at('.ainoflow/card.md'))) { write(ws, '.ainoflow/card.md', card(label)); ws.report.added.push('.ainoflow/card.md, to be filled with the owner'); }

  const allowMessaging = values.allow === 'messaging' || (values.allow === undefined && messagingAllowed(ws));
  const allow = [...READ_COMMANDS, ...(allowMessaging ? MESSAGING_COMMANDS : [])];
  claudeSettings(ws, { allow: claude ? allow : [], check: claude && messagingOnMcp ? 'ainoflow-messaging' : null, listen: claude && messaging });
  mcpServers(ws, mcp, keep);
  codexRules(ws, clients.includes('codex') ? allow : []);
  codexOldServers(ws);

  const after = findProject(project.root);
  const { policy, ignored } = effectivePolicy(settings.policy, committedPolicy(project.root));
  const next = [];
  if (!after.configured) next.push('Commit .ainoflow/ and the files above: until .ainoflow/config.json is committed only commands that change nothing run.');
  if (!existsSync(namesFilePath(label)) && policy.names !== 'optional') next.push(`Put the project's private names in ${namesFilePath(label)}, one per line, or run ainoflow outgoing --names-none: until then no message passes the check.`);
  if (Object.values(mcp).some((entries) => entries.length)) next.push('Restart Claude Code from the project root so the MCP servers load; it asks once to approve them.');
  for (const [file, entries] of Object.entries(mcp)) if (file !== '.mcp.json' && entries.length) next.push(`Start the session of ${file.slice(10, -9)} with claude --mcp-config ${file} --strict-mcp-config.`);
  if (clients.includes('codex')) next.push('Codex reads .codex/rules only in a trusted project, and asks for every command until then.');
  if (!config.clients) {
    next.push(`The clients were found by ${signs.length ? signs.join(', ') : 'nothing in the project, so both are set up'}: ${clients.join(', ')}. Choose them with --clients claude,codex, which .ainoflow/config.json then keeps.`);
  }
  if (project.repository && project.root !== project.repository) ws.report.notes.push(`the settings are in ${project.root}, below the repository's top: start the clients there, or their hooks do not find .ainoflow/run.mjs`);
  print({
    label, labelFrom: project.labelFrom, configured: after.configured, clients, mcp: settings.mcp, allow,
    connections: settings.connections, ...ws.report, policy, ...(ignored.length ? { notInForce: ignored } : {}), next,
  });
  return 0;
}

function remove(project, ws) {
  claudeSettings(ws, { allow: [], check: null, listen: false });
  mcpServers(ws, {});
  codexRules(ws, []);
  codexOldServers(ws);
  const take = (file, ours, why) => {
    if (!existsSync(ws.at(file))) return;
    if (ours(readFileSync(ws.at(file), 'utf8'))) { ws.remove(file); ws.report.removed.push(file); } else ws.report.kept.push(`${file}: ${why}`);
  };
  take('.ainoflow/run.mjs', (text) => text.includes(MARK), 'not the one setup writes');
  take('.ainoflow/card.md', (text) => lf(text) === card(project.label), 'filled in with the owner');
  // The config goes only while it holds nothing but what setup chose; the owner's choices keep it.
  const owners = ownChoices(project.config);
  take('.ainoflow/config.json', () => !owners.length, `holds the owner's ${owners.join(', ')}; delete it by hand, and commit that, to disconnect the project`);
  try { if (!readdirSync(ws.at('.ainoflow')).length) rmdirSync(ws.at('.ainoflow')); } catch { /* none, or not empty */ }
  print({ ...ws.report, next: [
    'Commit the removal: until then the committed .ainoflow/config.json stays in force.',
    `The key stays in ${keyFilePath(project.label)}; move it away only once no project of this account uses it.`,
  ] });
  return 0;
}

// What in a config someone chose beyond what setup writes by itself: a label, a policy, a wake list, connections other
// than the default, or anything else it holds.
function ownChoices(config) {
  if (!config || typeof config !== 'object') return [];
  const found = Object.keys(config).filter((key) => !['version', 'connections', 'clients', 'mcp', 'policy'].includes(key));
  if (config.policy && Object.keys(config.policy).length) found.push('policy');
  if (config.connections && JSON.stringify(config.connections) !== JSON.stringify([{ name: 'main', areas: 'all', sessions: 'all' }])) found.push('connections');
  return found;
}

function write(ws, file, text) {
  mkdirSync(dirname(ws.at(file)), { recursive: true });
  writeFileSync(ws.at(file), text);
}
