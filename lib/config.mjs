// The project's Ainoflow settings, .ainoflow/config.json under Git: which connections it has, which one a session
// uses, which session listens, and which policy is in force. It reads format 1 (groups, as the first version wrote
// it) as format 2 without widening access. Nothing here holds a key. Library functions throw Stop; the caller exits.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LABEL, listenerPath, lockHolder, lockPath, stop } from './keyfile.mjs';
import { runGit } from './project.mjs';

export const VERSION = 2;
export const AREAS = ['messaging', 'memory', 'storage', 'files', 'inbox'];
// "all" means these: every area this version knows, except the inbox, which reads mail from outside and is
// connected only where a connection names it.
export const SHARED = ['messaging', 'memory', 'storage', 'files'];
const GROUPS = { chat: ['messaging'], data: ['memory', 'storage', 'files'] };
const NAME = /^[a-z][a-z0-9-]{0,31}$/;

// Format 1 as format 2. A group every session had stays for every session; the opt-in groups become one connection
// with a session of its own, so a plain session gets neither their servers nor their commands; the inbox becomes a
// connection of its own, marked untrusted. Format 1 always wrote MCP settings, so mcp stays on.
export function fromV1(v1) {
  const groups = v1.features ?? Object.keys(GROUPS);
  const mode = (group) => typeof v1.servers === 'string' ? v1.servers : v1.servers?.[group] ?? 'all';
  const shared = groups.filter((group) => mode(group) !== 'opt-in');
  const optIn = groups.filter((group) => mode(group) === 'opt-in');
  const connections = [];
  if (shared.length) {
    const areas = !v1.features && !optIn.length ? 'all' : shared.flatMap((group) => GROUPS[group] ?? []);
    connections.push({ name: 'main', label: v1.label, areas, sessions: 'all' });
  }
  if (optIn.length) {
    const name = optIn.length === 1 ? optIn[0] : 'opt-in';
    connections.push({ name, label: v1.label, areas: optIn.flatMap((group) => GROUPS[group] ?? []), sessions: name });
  }
  if (v1.inbox?.label) connections.push({ name: 'inbox', label: v1.inbox.label, areas: ['inbox'], sessions: 'inbox', untrusted: true });
  return { version: VERSION, label: v1.label, connections, mcp: true, policy: {} };
}

// A format-2 object with its defaults, checked: one connection per name, at most one for every session.
export function normalize(raw) {
  const config = raw.version === VERSION ? structuredClone(raw) : fromV1(raw);
  if (!LABEL.test(config.label ?? '')) stop('.ainoflow/config.json names no valid label.');
  config.connections ??= [{ name: 'main', label: config.label, areas: 'all', sessions: 'all' }];
  config.policy ??= {};
  config.mcp ??= false;
  const seen = new Set();
  for (const connection of config.connections) {
    connection.label ??= config.label;
    connection.areas ??= 'all';
    connection.sessions ??= 'all';
    if (!NAME.test(connection.name ?? '') || seen.has(connection.name)) stop(`.ainoflow/config.json: each connection needs a name of its own (lowercase letters, digits, "-"): "${connection.name}".`);
    seen.add(connection.name);
    if (!LABEL.test(connection.label)) stop(`.ainoflow/config.json: connection "${connection.name}" names no valid label.`);
    if (connection.areas !== 'all' && !(Array.isArray(connection.areas) && connection.areas.every((area) => AREAS.includes(area)))) {
      stop(`.ainoflow/config.json: connection "${connection.name}" has areas ${JSON.stringify(connection.areas)}; use "all" or some of ${AREAS.join(', ')}.`);
    }
    if (connection.sessions !== 'all' && !NAME.test(connection.sessions)) stop(`.ainoflow/config.json: connection "${connection.name}" names its sessions "${connection.sessions}"; use "all" or a name.`);
  }
  if (config.connections.filter((connection) => connection.sessions === 'all').length > 1) stop('.ainoflow/config.json: only one connection can serve every session.');
  return config;
}

// .ainoflow/config.json as the working tree holds it, as format 2 to change: format 1 is moved (fromV1), keeping the
// label it names, and a missing file is the default, with its connection main written out so a connection added
// beside it keeps it. A format-2 file without a label gets none, so a label taken from origin stays origin's.
export function editableConfig(project) {
  const raw = project.config;
  if (!raw) return { version: VERSION, connections: [{ name: 'main', areas: 'all', sessions: 'all' }] };
  return raw.version === VERSION ? structuredClone(raw) : fromV1({ ...raw, label: raw.label ?? project.label });
}

// Writes .ainoflow/config.json after checking it as the commands will read it; the path written.
export function saveConfig(project, config) {
  normalize({ ...config, label: config.label ?? project.label });
  const file = join(project.configDir ?? project.root, '.ainoflow', 'config.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  return file;
}

export function readConfig(dir) {
  let raw;
  try { raw = JSON.parse(readFileSync(join(dir, '.ainoflow', 'config.json'), 'utf8')); } catch { stop(`No readable .ainoflow/config.json in ${dir}.`); }
  return normalize(raw);
}

export const areasOf = (connection) => connection.areas === 'all' ? SHARED : connection.areas;

// The connection a session works on: the one it was started with (AINOFLOW_CONNECTION), else the one for every session.
export function connectionFor(config, env = process.env) {
  const named = env.AINOFLOW_CONNECTION;
  const list = config.connections.map((connection) => `"${connection.name}" (sessions: ${connection.sessions})`).join(', ');
  if (named) {
    const connection = config.connections.find((candidate) => candidate.name === named);
    if (!connection) stop(`AINOFLOW_CONNECTION names "${named}", which this project does not have, so no connection serves this session. Its connections: ${list}.`, 4);
    return connection;
  }
  const shared = config.connections.find((connection) => connection.sessions === 'all');
  if (!shared) stop(`No connection serves every session of this project. Start this session on one with AINOFLOW_CONNECTION=<name>: ${list}.`, 4);
  return shared;
}

// The policy as it stands in the HEAD commit: null outside Git, {} when the file is not committed. `HEAD:./path` is
// read relative to the folder, so a project whose settings sit below the repository's top is read right.
export function committedPolicy(dir) {
  if (!dir) return null;
  const inside = runGit(dir, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.out !== 'true') return null;
  const shown = runGit(dir, ['show', 'HEAD:./.ainoflow/config.json']);
  if (!shown.ok) return {};
  try { return normalize(JSON.parse(shown.out)).policy; } catch { return {}; }
}

// A relaxation counts only once it is committed; a tightening counts at once. Outside Git the file is all there is.
export function effectivePolicy(working = {}, committed = null) {
  if (committed === null) return { policy: working, ignored: [] };
  const policy = {};
  const ignored = [];
  const both = (key, value) => {
    if (working[key] === value && committed[key] === value) policy[key] = value;
    else if (working[key] === value) ignored.push(`${key}: ${JSON.stringify(value)}`);
  };
  both('names', 'optional');
  both('checkWrites', 'secrets');
  if (working.namesCommand) {
    if (working.namesCommand === committed.namesCommand) policy.namesCommand = working.namesCommand;
    else ignored.push('namesCommand');
  }
  if (working.emailsAllowed?.length) {
    const kept = new Set((committed.emailsAllowed ?? []).map((address) => address.toLowerCase()));
    policy.emailsAllowed = working.emailsAllowed.filter((address) => kept.has(address.toLowerCase()));
    for (const address of working.emailsAllowed) if (!kept.has(address.toLowerCase())) ignored.push(`emailsAllowed: ${address}`);
  }
  return { policy, ignored };
}

// Whether this session is the one that listens for the agent: started with AINOFLOW_SESSION=listener, or the session
// the listener recorded: the Claude Code session of watch, or the Herdr pane or hc terminal that on --herdr woke, the
// last only while that on still holds the listener's lock.
export function listensHere(label, agentId, env = process.env) {
  if (env.AINOFLOW_SESSION === 'listener') return true;
  if (!agentId) return false;
  let entry;
  try { entry = JSON.parse(readFileSync(listenerPath(label, agentId), 'utf8')); } catch { return false; }
  const same = (field, value) => typeof entry?.[field] === 'string' && Boolean(value) && entry[field] === value;
  if (same('session', env.CLAUDE_CODE_SESSION_ID)) return true;
  return (same('pane', env.HERDR_PANE_ID) || same('terminal', env.HC_TERMINAL_ID)) && lockHolder(lockPath(label, agentId)) > 0;
}
