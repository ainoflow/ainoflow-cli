// ainoflow doctor
// Checks this project's connection to Ainoflow and changes nothing: the label and where it came from, whether a
// configuration is in force (committed, outside Git present), each connection's key, agent and level as the service
// confirms them, that an untrusted connection's key reaches no project of the project's own key (contract 8.4), the
// private-name list, the policy in force with every relaxation, and that what setup writes for the project's clients
// is there and current. Each check says what is wrong and the step that fixes it; a warning does not fail.
// Exit: 0 every check passed; 1 a check failed.
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { parseArgs } from 'node:util';
import { version } from './about.mjs';
import { call, print, refusalText } from './client.mjs';
import {
  CHECK, CLIENTS, CODEX_RULES, LISTEN, MESSAGING_COMMANDS, READ_COMMANDS, RULES_MARK, RUN_MARK, claudeRule, codexRulesText, detectClients, lf,
  messagingAllowed, ourServer, workspace,
} from './clients.mjs';
import { areasOf, committedPolicy, editableConfig, effectivePolicy, normalize } from './config.mjs';
import { Stop, keyFilePath, namesFilePath, readKeyFile } from './keyfile.mjs';
import { findProject } from './project.mjs';


export async function run(command, args) {
  parseArgs({ args, options: {} });
  const project = findProject();
  const checks = [];
  const add = (check, ok, detail, next, warning = false) => checks.push({ check, ok, ...(warning && !ok ? { warning: true } : {}), detail, ...(next && !ok ? { next } : {}) });
  const report = () => {
    const failed = checks.some((check) => !check.ok && !check.warning);
    print({ ok: !failed, version: version(), folder: project.root, label: project.label, labelFrom: project.labelFrom, configured: project.configured, ...(project.notes.length ? { notes: project.notes } : {}), checks, ...extra });
    return failed ? 1 : 0;
  };
  const extra = {};
  add('label', Boolean(project.label), project.label ? `"${project.label}" from ${project.labelFrom}` : project.problem, 'Run doctor in the project\'s folder, or give the repository an origin.');
  if (!project.label) return report();
  const { label } = project;
  add('configuration', project.configured, project.configured ? '.ainoflow/config.json is in force' : 'no committed .ainoflow/config.json: only commands that change nothing run', 'Run ainoflow setup, then commit .ainoflow/.');

  let inForce;
  try { inForce = normalize({ ...(project.inForce ?? { version: 2 }), label: project.inForce?.label ?? label }); } catch (error) {
    if (!(error instanceof Stop)) throw error;
    add('configuration file', false, error.message, 'Fix .ainoflow/config.json with ainoflow connection add|remove, or run ainoflow setup.');
    return report();
  }
  let working = inForce;
  if (project.config) {
    try { working = normalize({ ...editableConfig(project), label: project.config.label ?? label }); } catch (error) {
      if (!(error instanceof Stop)) throw error;
      add('working copy', false, error.message, 'Fix .ainoflow/config.json before committing it.', true);
    }
  }
  if (project.configured && JSON.stringify(working.connections) !== JSON.stringify(inForce.connections)) {
    add('working copy', false, 'the connections in .ainoflow/config.json differ from the committed ones, which stay in force', 'Commit .ainoflow/config.json, or restore it.', true);
  }
  extra.connections = inForce.connections;

  // Each connection's key, as the service confirms it.
  const reach = {};
  for (const connection of inForce.connections) {
    const name = `connection "${connection.name}"`;
    const stored = readKeyFile(keyFilePath(connection.label));
    if (!stored) { add(name, false, `this account holds no key for "${connection.label}"`, `Accept an invitation with ainoflow connect${connection.label === label ? '' : ` --label ${connection.label}`}.`); continue; }
    let answer;
    try { answer = await call({ stored }, 'GET', '/api/v1/whoami', { accept: [401, 403], attempts: 3 }); } catch (error) {
      if (!(error instanceof Stop)) throw error;
      add(name, false, `the key of "${connection.label}" was not checked: ${error.message}`, 'Try again later.');
      continue;
    }
    if (answer.status !== 200) { add(name, false, `the key of "${connection.label}" was refused: ${refusalText(answer.status, answer.text)}`, 'Ask the owner: the key may have been revoked.'); continue; }
    const me = answer.json ?? {};
    const home = (me.projects ?? []).find((entry) => entry.isHome);
    reach[connection.label] = new Set((me.projects ?? []).map((entry) => entry.id));
    add(name, Boolean(me.agent), `label "${connection.label}", agent ${me.agent?.name ?? 'none'}, project ${home?.name ?? 'unknown'} at level ${home?.level ?? 'unknown'}, areas ${areasOf(connection).join(', ')}, sessions ${connection.sessions}`, 'Register an agent of the key: ainoflow agent register <label>/<name>, then name it in the key file with ainoflow connect --name.');
  }
  for (const connection of inForce.connections.filter((entry) => entry.untrusted)) {
    const own = reach[label];
    const theirs = reach[connection.label];
    if (!own || !theirs) continue;
    const shared = [...theirs].filter((id) => own.has(id));
    add(`separation of "${connection.name}"`, connection.label !== label && !shared.length,
      connection.label === label ? 'an untrusted connection uses the project\'s own key' : shared.length ? `its key reaches ${shared.length} project(s) of the key of "${label}"` : `its key reaches no project of the key of "${label}"`,
      'Give the untrusted connection a key of a project of its own, which holds only what it reads (contract section 8.4).', true);
  }

  // The policy in force and the private names.
  const { policy, ignored } = effectivePolicy(working.policy, committedPolicy(project.root));
  extra.policy = policy;
  if (ignored.length) extra.notInForce = ignored;
  const relaxations = Object.keys(policy);
  add('policy', true, relaxations.length ? `relaxed: ${relaxations.join(', ')}` : 'strict');
  const names = existsSync(namesFilePath(label)) || policy.names === 'optional' || Boolean(policy.namesCommand);
  add('private names', names, names ? 'a list is there' : `no list in ${namesFilePath(label)}: no message passes the check`, 'Put one name per line there, or run ainoflow outgoing --names-none.');

  // What setup writes for the clients.
  const ws = workspace(project.root);
  const clients = working.clients ?? detectClients(ws);
  // Every hook and MCP header calls ainoflow by name, so it must be on the PATH the clients run them with.
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', '.ps1', ''] : [''];
  const cli = (process.env.PATH ?? process.env.Path ?? '').split(delimiter).filter(Boolean)
    .flatMap((dir) => exts.map((ext) => join(dir, `ainoflow${ext}`))).find((file) => existsSync(file));
  add('installed command', Boolean(cli), cli ? `ainoflow is ${cli}` : 'no ainoflow on the PATH, so the hooks and MCP headers setup writes do nothing', 'Install it: npm install -g @ainoflow/cli (on a server, whoever maintains it).');
  const run = existsSync(ws.at('.ainoflow/run.mjs')) ? readFileSync(ws.at('.ainoflow/run.mjs'), 'utf8') : null;
  if (run !== null && run.split(/\r?\n/).slice(0, 3).some((line) => line.includes(RUN_MARK))) {
    add('run.mjs', false, '.ainoflow/run.mjs of an earlier setup is still there', 'Run ainoflow setup: it takes it away and rewrites its hooks.');
  }
  const allow = [...READ_COMMANDS, ...(messagingAllowed(ws) ? MESSAGING_COMMANDS : [])];
  const messaging = inForce.connections.some((connection) => areasOf(connection).includes('messaging'));
  for (const client of clients.filter((name) => CLIENTS.includes(name))) {
    if (client === 'claude') {
      const settings = ws.readJson('.claude/settings.json') ?? {};
      const missing = allow.map(claudeRule).filter((rule) => !(settings.permissions?.allow ?? []).includes(rule));
      const listens = (settings.hooks?.Stop ?? []).some((entry) => (entry?.hooks ?? []).some((hook) => hook?.command === LISTEN));
      // With MCP: the servers of each connection, and the outgoing check before the messaging tools.
      const lacking = [];
      if (working.mcp) {
        for (const connection of inForce.connections) {
          const file = connection.sessions === 'all' ? '.mcp.json' : `.ainoflow/${connection.name}.mcp.json`;
          if (!Object.values(ws.readJson(file)?.mcpServers ?? {}).some(ourServer)) lacking.push(`no server of setup's in ${file}`);
        }
        const checked = (settings.hooks?.PreToolUse ?? []).some((entry) => entry?.matcher === 'mcp__ainoflow-messaging__messaging_(send|create_channel)' && (entry?.hooks ?? []).some((hook) => hook?.command === CHECK));
        if (messaging && !checked) lacking.push('the outgoing check before the MCP messaging tools is missing, so what they send goes unchecked');
      }
      const ok = !missing.length && (!messaging || listens) && !lacking.length;
      add('Claude Code', ok, ok ? 'allow rules, hooks and servers of setup are there' : [missing.length ? `${missing.length} allow rule(s) missing` : '', messaging && !listens ? 'the listening check is missing' : '', ...lacking].filter(Boolean).join('; '), 'Run ainoflow setup.');
    }
    if (client === 'codex') {
      const text = existsSync(ws.at(CODEX_RULES)) ? readFileSync(ws.at(CODEX_RULES), 'utf8') : null;
      const current = text !== null && lf(text) === codexRulesText(allow);
      add('Codex', current, current ? `the allow rules of setup are in ${CODEX_RULES}` : text === null ? `${CODEX_RULES} is missing` : text.startsWith(RULES_MARK) ? `${CODEX_RULES} is out of date` : `${CODEX_RULES} is not the one setup writes`, 'Run ainoflow setup; Codex reads it once the project is trusted.');
    }
  }
  return report();
}
