// ainoflow status
// Which project this folder belongs to, the label of its key and where the label came from, whether this account
// holds that key, and, as the service confirms it, the agent, the Ainoflow project and the level; its own version;
// and whether a configuration is in force (configured: .ainoflow/config.json committed, outside Git present), without
// which only commands that change nothing run. It reads only the key file of this project's label: of the account's
// other key files it says how many there are, never which.
// Exit: 0 connected; 3 this account holds no key for the label; 1 no label, or the key is refused or not checked.
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { version } from './about.mjs';
import { call, print, refusalText } from './client.mjs';
import { LABEL, Stop, keyDir, keyFilePath, readKeyFile } from './keyfile.mjs';
import { findProject } from './project.mjs';

// Where a person's pasted invitation is saved before connect reads it: beside the keys, private to the account.
export const incomingDir = (env = process.env) => join(keyDir(env), 'incoming');

// How many other labels this account holds keys for: a count only, never a name or a key, and no other key file is
// opened. A key file the command keeps is a regular file of this folder, so a link to a file elsewhere, such as a
// program's own token, is not counted.
export function otherLabels(label, env = process.env) {
  const dir = keyDir(env);
  try {
    return readdirSync(dir).filter((name) => {
      if (!name.endsWith('.env') || !LABEL.test(name.slice(0, -4)) || name.slice(0, -4) === label) return false;
      try { return lstatSync(join(dir, name)).isFile(); } catch { return false; }
    }).length;
  } catch { return 0; }
}

// The status of one label of a project: { status, code }, where code is the exit code above.
export async function statusOf(project, { label = project.label, labelFrom = project.labelFrom, env = process.env } = {}) {
  const status = { connected: false, version: version(), folder: project.root, label, labelFrom, configured: project.configured };
  if (project.notes.length) status.notes = [...project.notes];
  if (!label) {
    status.next = project.problem;
    return { status, code: 1 };
  }
  status.keyFile = keyFilePath(label);
  status.otherLabels = otherLabels(label, env);
  let stored = readKeyFile(status.keyFile);
  if (!stored && env.CI && env.AINOFLOW_API_KEY) {
    stored = { key: env.AINOFLOW_API_KEY, agentId: env.AINOFLOW_AGENT || undefined };
    status.keyFrom = 'AINOFLOW_API_KEY';
  }
  if (!stored) {
    status.next = `This account holds no key for "${label}". Ask the owner for an invitation to this project's Ainoflow project, save it as pasted in a new file in ${incomingDir(env)} (mode 600), then run \`ainoflow connect --link-file <file> --check\` to see what it gives, and the same without --check to accept it.`;
    return { status, code: 3 };
  }
  let answer;
  try {
    answer = await call({ stored }, 'GET', '/api/v1/whoami', { accept: [401, 403], attempts: 3 });
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    status.next = `This account holds the key of "${label}", but it was not checked: ${error.message}. Try again later.`;
    return { status, code: 1 };
  }
  if (answer.status !== 200) {
    status.refused = refusalText(answer.status, answer.text);
    status.next = answer.status === 401
      ? `The key of "${label}" was refused: it may have been revoked. Ask the owner. A new invitation is accepted under this label only after ${status.keyFile} is moved away; connect never replaces a key file.`
      : `The agent named in ${status.keyFile} is not an agent of its key any more. Ask the owner which agent this project uses.`;
    return { status, code: 1 };
  }
  const me = answer.json ?? {};
  const projects = (me.projects ?? []).map(({ id, name, level, isHome }) => ({ id, name, level, isHome: Boolean(isHome) }));
  const home = projects.find((entry) => entry.isHome) ?? projects.find((entry) => entry.id === me.homeProjectId);
  Object.assign(status, {
    connected: true,
    agent: me.agent ? { id: me.agent.id, name: me.agent.name } : null,
    kid: me.kid ?? null,
    project: home ? { id: home.id, name: home.name, level: home.level } : null,
    projects,
  });
  if (!me.agent) (status.notes ??= []).push(`${status.keyFile} names no agent, so messaging cannot be used until one is registered`);
  if (!project.configured) {
    status.next = 'Commands that change nothing run. Nothing is sent, written or acknowledged until .ainoflow/config.json is committed: run `ainoflow setup`, which says what it writes, then commit .ainoflow/.';
  }
  return { status, code: 0 };
}

export async function run(command, args) {
  parseArgs({ args, options: {} });
  const { status, code } = await statusOf(findProject());
  print(status);
  return code;
}
