// Which project a folder belongs to, and which labels name its keys, so that every checkout, worktree and subfolder
// of a project finds the same key and no project takes another's by mistake.
// The label is the name of the repository in origin, lowercased; for a submodule, the outermost repository's.
// .ainoflow/config.json sets "label" only for an exception (no origin, two repositories of one name, a key for part
// of a project). In Git an exception counts once it is committed, like a relaxation of the policy: a label only in
// the working tree is ignored with a note. Inside a submodule only the outer repository's config counts, so a
// submodule cannot bring a label of its own. Outside Git the file is all there is. Where Git cannot read a
// repository the label is not known, and without origin and without a label there is no project: nothing is guessed.
// Nothing here reads a key.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';

export const LABEL = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const CONFIG_FILE = '.ainoflow/config.json';

// git by its full path from PATH. A bare name would be looked up in the working folder first on Windows, where a
// git.exe of the project would then decide the label.
let gitFound;
export function gitPath(env = process.env) {
  if (gitFound !== undefined) return gitFound;
  gitFound = null;
  for (const dir of (env.PATH ?? env.Path ?? '').split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const candidate = join(dir, process.platform === 'win32' ? 'git.exe' : 'git');
    try { if (statSync(candidate).isFile()) { gitFound = candidate; break; } } catch { /* not here */ }
  }
  return gitFound;
}

// The environment git runs in: without the GIT_* variables, which could point it at another repository, another
// origin or another configuration than the folder's own.
const gitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));

// One git command in a folder: { ok, out, reason }. reason is the first line git wrote on failure.
export function runGit(cwd, args) {
  const exe = gitPath();
  if (!exe) return { ok: false, out: '', reason: 'git is not installed' };
  const run = spawnSync(exe, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 20_000, env: gitEnv() });
  if (run.status === 0 && !run.error) return { ok: true, out: run.stdout.trim(), reason: '' };
  return { ok: false, out: '', reason: (run.error?.message ?? run.stderr ?? '').trim().split('\n')[0] };
}
// Its trimmed output, or null when git is missing or the command fails.
export const git = (cwd, args) => { const run = runGit(cwd, args); return run.ok ? run.out : null; };

// The label an address of a repository gives: its last path segment without .git, lowercased; null when that is no
// label. The address may hold a credential, so it is never printed, only this.
export function labelOfUrl(url) {
  const path = String(url ?? '').trim().replace(/[?#].*$/, '').replace(/[\\/]+$/, '');
  const name = (path.split(/[\\/:]/).pop() ?? '').replace(/\.git$/i, '').toLowerCase();
  return LABEL.test(name) ? name : null;
}

const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

// The repository of a folder: its top, the outermost repository when it is a submodule, and the chain between.
function repositoryOf(start) {
  const top = git(start, ['rev-parse', '--show-toplevel']);
  if (!top) return null;
  const chain = [resolve(top)];
  for (let depth = 0; depth < 10; depth++) {
    const up = git(chain.at(-1), ['rev-parse', '--show-superproject-working-tree']);
    if (!up) break;
    chain.push(resolve(up));
  }
  return { top: chain[0], outer: chain.at(-1), chain };
}

// The folder that makes this one part of a Git repository, if any: one named .git, or one that holds .git.
function gitMarker(start) {
  for (let dir = start; ; dir = dirname(dir)) {
    if (basename(dir) === '.git' || existsSync(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

// The nearest folder upwards that holds .ainoflow/config.json, never above the outermost repository.
function configDirOf(start, limit) {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    if (existsSync(join(dir, CONFIG_FILE))) return dir;
    if ((limit && same(dir, limit)) || dirname(dir) === dir) return null;
  }
}

const readJson = (text) => { try { return JSON.parse(text); } catch { return undefined; } };
const validLabel = (value) => (typeof value === 'string' && LABEL.test(value) ? value : null);
// Every label a config names: its own, its connections' and the inbox of format 1.
const labelsOf = (config) => (config && typeof config === 'object' ? [
  config.label,
  ...(Array.isArray(config.connections) ? config.connections.map((connection) => connection?.label) : []),
  config.inbox?.label,
].filter(validLabel) : []);

// The project of a folder, found once; it never stops, it says what is missing in `problem`.
//   root        the folder of the project's settings: the one with .ainoflow/config.json, else the repository
//   label       the project's label, or null;  labelFrom: where it came from
//   labels      every label this project may use: its own and the committed connections'
//   config      the working-tree .ainoflow/config.json, or null;  notes: what a person should know
// The folder is the working folder unless a caller names one: no environment variable chooses it, so a value left
// in a shell by another project never points a command at that project's key.
export function findProject(given = process.cwd()) {
  const notes = [];
  const none = (problem, extra = {}) => ({ root: null, configDir: null, repository: null, config: null, inForce: null, configured: false, label: null, labelFrom: null, labels: new Set(), notes, problem, ...extra });
  // The real path, as git reports it: without links, and on Windows with long names instead of short ones such as
  // RUNNER~1, so the search for the config stops at the repository's top.
  let start;
  try { start = realpathSync.native(given); } catch { return none(`The folder ${given} does not exist, so it belongs to no project.`); }
  if (!statSync(start).isDirectory()) return none(`${given} is not a folder, so it belongs to no project.`);

  const repository = repositoryOf(start);
  const marker = repository ? null : gitMarker(start);
  if (marker) {
    const { reason } = runGit(start, ['rev-parse', '--show-toplevel']);
    return none(`Git cannot read the repository of this folder (${reason || 'no reason given'}), so its label is not known. Run the command in the project's working tree, or fix what Git reports.`);
  }
  // Inside a submodule the search starts in the outer repository, at the folder that holds the outermost submodule.
  const searchFrom = repository && repository.chain.length > 1 ? dirname(repository.chain.at(-2)) : start;
  const configDir = configDirOf(searchFrom, repository?.outer);
  let config = null;
  if (configDir) {
    let text;
    try { text = readFileSync(join(configDir, CONFIG_FILE), 'utf8'); } catch { /* a folder, or not readable */ }
    config = text === undefined ? undefined : readJson(text);
    if (config === undefined || config === null || typeof config !== 'object') {
      notes.push(`${join(configDir, CONFIG_FILE)} is not a readable JSON object, so it was not read`);
      config = null;
    }
  }

  let label = null;
  let labelFrom = null;
  let inForce = config;
  if (!repository) {
    label = validLabel(config?.label);
    if (label) labelFrom = CONFIG_FILE;
  } else {
    // `HEAD:./path` is read relative to the folder, so a config below the repository's top is found too.
    const committedText = configDir ? git(configDir, ['show', `HEAD:./${CONFIG_FILE}`]) : null;
    const committed = committedText === null ? null : readJson(committedText) ?? null;
    inForce = committed;
    const originUrl = git(repository.outer, ['config', '--get', 'remote.origin.url']);
    const originLabel = originUrl ? labelOfUrl(originUrl) : null;
    if (validLabel(committed?.label)) { label = committed.label; labelFrom = CONFIG_FILE; }
    else if (originLabel) { label = originLabel; labelFrom = repository.chain.length > 1 ? 'origin of the outer repository' : 'origin'; }
    const working = validLabel(config?.label);
    if (working && working !== label) notes.push(`${CONFIG_FILE} names the label "${working}", which counts only once it is committed; in force: ${label ? `"${label}"` : 'none'}`);
    const uncommitted = labelsOf(config).filter((name) => name !== label && !labelsOf(committed).includes(name) && name !== working);
    if (uncommitted.length) notes.push(`${CONFIG_FILE} names the label(s) ${uncommitted.map((name) => `"${name}"`).join(', ')}, which count only once committed`);
    if (!label) {
      return none(originUrl
        ? `The repository name in origin is no label (lowercase letters, digits, ".", "_", "-"): set "label" in ${CONFIG_FILE} and commit it.`
        : `This repository has no origin, so it names no label: add the remote origin, or set "label" in ${CONFIG_FILE} and commit it.`,
      { root: configDir ?? repository.outer, configDir, repository: repository.outer, config });
    }
  }
  if (!label) {
    return none(`This folder is in no Git repository${configDir ? ` and ${CONFIG_FILE} names no valid label` : ` and has no ${CONFIG_FILE}`}, so it names no label and belongs to no project. Run the command in the project's folder.`,
      { root: configDir, configDir, config });
  }
  const labels = new Set([label, ...labelsOf(inForce)]);
  // A configuration is in force once it is committed (outside Git: once it exists); until then the project has no
  // connection, and no command changes anything at the service (contract section 5.6).
  const configured = Boolean(inForce) && typeof inForce === 'object' && !Array.isArray(inForce);
  return { root: configDir ?? repository?.outer ?? null, configDir, repository: repository?.outer ?? null, config, inForce: configured ? inForce : null, configured, label, labelFrom, labels, notes, problem: null };
}
