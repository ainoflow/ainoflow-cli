// ainoflow connect --link-file <file> [--check] [--label <label>] [--name <agent>]
// Accepts an Ainoflow invitation (a project, chat or channel link) for this project. The person's invitation is saved
// as pasted in a new file in ~/.config/ainoflow/incoming/, so the link is never part of a command line, a log or a
// repository; the first Ainoflow link in the file is the one used.
//   --check    what the invitation gives (kind, what it leads to, level, end, claims left), as the service
//              describes it; changes nothing and keeps the file
//   --label    the label the key is kept under, one of this project's labels; its own label by default
//   --name     the agent: of a new key, <label>/root by default; with the label's key, the agent of it that claims,
//              registered first when the key has none of that name
// Without --check the link is claimed: with the label's key when this account holds one, so no second key is made,
// else a new key is issued and kept in ~/.config/ainoflow/<label>.env, mode 600. Then the link file is deleted, the
// key is checked and `ainoflow status` of the label is printed. A key is kept and used only under a label of this
// project, never another project's. Neither the key nor the link's secret is ever printed.
// Exit: 0 accepted or checked; 1 refused by the service, or an error; 2 no Ainoflow link in the file, a link of
// another host, or a label that is not this project's.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { usageOf } from './about.mjs';
import { print } from './client.mjs';
import { LABEL, agentOf, apiBase, assertWritable, keyFilePath, readKeyFile, refusal, stop, writeKeyFile } from './keyfile.mjs';
import { findProject, git } from './project.mjs';
import { incomingDir, statusOf } from './status.mjs';

const LINK = /https?:\/\/[^\s"'<>()[\]]+\/public\/links\/alnk_[0-9a-f]+/;
const PATH = /^\/api\/v1\/public\/links\/alnk_[0-9a-f]+$/;
export const hide = (text) => String(text).replace(/(alnk|aonb)_[0-9A-Za-z]+/g, '$1_<hidden>');
// What a claim answer may show: kid names the key to a person (to revoke it) and is no secret; the key, its prefix
// and suffix stay out.
const SHOWN = ['kind', 'kid', 'name', 'agentId', 'homeProjectId', 'projects', 'channelId', 'channel', 'talkTo', 'talkToAgentId', 'counted'];

// What the service's description of a link says, as fields; a field it does not state is null. The text stays the
// source: the fields are read from its sentences ("This is a project link to the project "Demo", at the level
// write.", "It ends 2027-01-08T20:37:59Z and can be claimed 1 more time.").
export function described(text) {
  const summary = text.match(/^This is an? .*$/m)?.[0] ?? null;
  const claims = text.match(/can be claimed (\d+) more times?/)?.[1];
  return {
    kind: summary?.match(/^This is an? (project|chat|channel) link/)?.[1] ?? null,
    summary,
    level: text.match(/\bat the level (chat|read|write|admin)\b/)?.[1] ?? null,
    ends: text.match(/\bIt ends (\d{4}-\d{2}-\d{2}T[\d:.]+Z)/)?.[1] ?? null,
    claimsLeft: claims === undefined ? null : Number(claims),
  };
}

// The first Ainoflow link in the text, checked to be a link of the service this command talks to.
export function linkIn(text, base = apiBase()) {
  const found = String(text).match(LINK)?.[0];
  if (!found) stop('The file holds no Ainoflow link (…/api/v1/public/links/alnk_…). Save the invitation exactly as the person pasted it. Nothing was sent.', 2);
  let link;
  try { link = new URL(found); } catch { stop('The Ainoflow link in the file is broken. Nothing was sent.', 2); }
  if (link.origin !== base || link.username || link.password || !PATH.test(link.pathname) || link.search || link.hash) stop(`That is not an Ainoflow link of ${base}. Nothing was sent.`, 2);
  return link;
}

// The folder for invitations, private to the account, made when it is missing.
export function ensureIncoming(env = process.env) {
  const dir = incomingDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch { /* Windows keeps the profile's own access rules */ }
  return dir;
}

// What a person should know about where the invitation lies; it is read either way.
function placeNotes(file, env) {
  const notes = [];
  const where = relative(incomingDir(env), resolve(file));
  if (where.startsWith('..') || resolve(where) === where) notes.push(`the invitation is outside ${incomingDir(env)}; keep invitations there, outside every repository`);
  if (git(dirname(resolve(file)), ['rev-parse', '--is-inside-work-tree']) === 'true') notes.push('the invitation lies inside a Git working tree: it must never be committed');
  if (process.platform !== 'win32') {
    try { if (statSync(file).mode & 0o077) notes.push('other accounts of this machine can read the invitation file: save it with mode 600'); } catch { /* read below */ }
  }
  return notes;
}

// Every message of this command passes hide: an error or a refusal may quote the address it was sent to.
const fail = (message, code = 1) => stop(hide(message), code);

// The agent of the label's key that claims: the one --name names, registered first when the key has no agent of that
// name, so a second agent of one key joins with connect alone; without --name the agent the key file names. The
// registration is part of connecting (contract 5.6) and stays when the claim is refused afterwards.
async function claimingAgent(stored, name, label, env) {
  if (!name) return { id: agentOf(stored, env) };
  const base = apiBase(env);
  const headers = { Authorization: `Bearer ${stored.key}`, Accept: 'application/json' };
  const listed = await send(`${base}/api/v1/agents?name=${encodeURIComponent(name)}&limit=200`, { headers }, 'Nothing was claimed.');
  if (!listed.ok) fail(`The agents of the key of "${label}" could not be read: ${await refusal(listed)}. Nothing was claimed.`);
  const list = await listed.json().catch(() => ({}));
  const found = (Array.isArray(list) ? list : list?.items ?? []).find((agent) => agent?.name === name);
  if (found?.id) return { id: found.id };
  const made = await send(`${base}/api/v1/agents`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ agents: [{ name }] }) },
    'Whether the agent was registered is not known; nothing was claimed.');
  if (!made.ok) fail(`The agent "${name}" could not be registered for the key of "${label}": ${await refusal(made)}. Nothing was claimed.`);
  const answer = await made.json().catch(() => ({}));
  const agent = answer?.agents?.[0] ?? answer;
  if (!agent?.id) fail(`The service registered "${name}" without naming its id. Nothing was claimed.`);
  console.error(`note: registered the agent "${name}" for the key of "${label}"`);
  return { id: agent.id, registered: name };
}
async function send(link, request, what) {
  try { return await fetch(link, { ...request, signal: AbortSignal.timeout(30_000) }); } catch (error) {
    return fail(`Ainoflow did not answer: ${error.message}. ${what} The link file is kept.`);
  }
}

export async function run(command, args, env = process.env) {
  const { values } = parseArgs({ args, options: {
    'link-file': { type: 'string' }, check: { type: 'boolean' }, label: { type: 'string' }, name: { type: 'string' },
  } });
  const file = values['link-file'];
  if (!file) stop(`Give the file that holds the invitation: --link-file <file>.\n${usageOf('connect.mjs')}`);
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { stop(`Cannot read ${file}.`); }
  const link = linkIn(text);
  for (const note of placeNotes(file, env)) console.error(`note: ${note}`);

  if (values.check) {
    const response = await send(link, { headers: { Accept: 'text/markdown' } }, 'Nothing was checked.');
    if (!response.ok) fail(`The invitation was refused: ${await refusal(response)}. It cannot be accepted; ask the person for a new one.`);
    // Only what the invitation gives. The service's text also says how to claim it by hand, which is this command's
    // job: it is shown only when its sentences are not recognised, and then without that part.
    const text = hide(await response.text());
    const fields = described(text);
    const shown = { checked: true, accepted: false, ...fields, linkFile: resolve(file) };
    if (!fields.summary) shown.description = text.split(/^## Claim/m)[0].trim();
    ensureIncoming(env);
    print(shown);
    return 0;
  }

  const project = findProject();
  for (const note of project.notes) console.error(`note: ${note}`);
  let label = values.label;
  let labelFrom = '--label';
  if (label === undefined) {
    if (!project.label) stop(project.problem);
    ({ label, labelFrom } = project);
  } else if (!LABEL.test(label)) {
    stop('--label takes lowercase letters, digits, ".", "_" or "-", such as the repository name.');
  } else if (label === project.label) labelFrom = project.labelFrom;
  // A key is kept only under a label of this project: under another project's label that project would use it.
  if (!project.labels.has(label)) {
    stop(`"${label}" is no label of this project (${[...project.labels].map((name) => `"${name}"`).join(', ') || 'this folder has none'}), so connect keeps no key under it here. A further label is named first in the committed .ainoflow/config.json. Nothing was sent.`, 2);
  }

  const keyFile = keyFilePath(label);
  const stored = readKeyFile(keyFile);
  if (!stored && existsSync(keyFile)) stop(`${keyFile} exists but holds no key. Move it away first; connect never replaces a key file. Nothing was sent.`);
  // An agent is named after its project's label, so no key holds an agent that reads as another project's.
  if (values.name !== undefined && !values.name.startsWith(`${label}/`)) {
    stop(`--name takes an agent of "${label}", such as ${label}/t2. Nothing was sent.`, 2);
  }
  let claiming = {};
  const request = { method: 'POST', headers: { Accept: 'application/json' } };
  if (stored) {
    // With the label's key: a project link adds its project to the key, a chat or channel link connects its agent.
    request.headers.Authorization = `Bearer ${stored.key}`;
    claiming = await claimingAgent(stored, values.name, label, env);
    if (claiming.id) request.headers['X-Agent'] = claiming.id;
  } else {
    try { assertWritable(keyFile); } catch { stop(`Cannot write ${keyFile}. Nothing was claimed.`); }
    request.headers['Content-Type'] = 'application/json';
    request.body = JSON.stringify({ name: values.name ?? `${label}/root` });
  }
  const response = await send(link, request, 'Whether it was claimed is not known.');
  if (!response.ok) {
    const kept = claiming.registered ? ` The agent "${claiming.registered}" was registered for the key and stays: ainoflow agent delete ${claiming.registered} removes it.` : '';
    fail(`The invitation was refused: ${await refusal(response)}. The link file is kept.${kept}`);
  }
  let answer;
  try { answer = await response.json(); } catch { answer = {}; }

  if (answer.apiKey) {
    if (stored) stop(`The claim issued a second key (${answer.kid}) although this account holds one for "${label}". It was not stored: ask the owner to revoke it.`);
    try {
      writeKeyFile(keyFile, { key: answer.apiKey, agentId: answer.agentId, agentName: answer.name });
    } catch {
      stop(`The key ${answer.kid} was issued but could not be written to ${keyFile}. It is lost: ask the owner to revoke it and send a new invitation.`);
    }
  }
  // Only what was accepted leaves anything behind: the folder for invitations is made now, never on a refusal.
  ensureIncoming(env);
  let linkFile = 'deleted';
  try { rmSync(file); } catch (error) { linkFile = `kept: ${file} could not be deleted (${error.code ?? error.message}); delete it now`; }

  const accepted = Object.fromEntries(SHOWN.filter((field) => answer[field] !== undefined && answer[field] !== null).map((field) => [field, answer[field]]));
  const { status, code } = await statusOf(project, { label, labelFrom, env });
  print({ accepted, keyStored: Boolean(answer.apiKey), linkFile, status });
  return code === 0 ? 0 : 1;
}
