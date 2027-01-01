// Which project a folder belongs to, and which labels name its keys, so that every checkout, worktree and subfolder
// of a project finds the same key and no project ever takes another's.
// The label is the name of the repository in origin, lowercased; for a submodule, the outermost repository's.
// .ainoflow/config.json sets "label" only for an exception (no origin, two repositories of one name, a key for part
// of a project). In Git an exception counts once it is committed, like a relaxation of the policy: a label only in
// the working tree is ignored with a note, so a session cannot point the command at another project's key by
// editing a file. Outside Git the file is all there is. Without origin and without a label there is no project.
// Nothing here reads a key.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const LABEL = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const CONFIG_FILE = '.ainoflow/config.json';

// One git command in a folder: its trimmed output, or null when git is missing or the command fails.
export function git(cwd, args) {
  const run = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 20_000 });
  return run.status === 0 && !run.error ? run.stdout.trim() : null;
}

// The label an address of a repository gives: its last path segment without .git, lowercased; null when that is no
// label. The address may hold a credential, so it is never printed, only this.
export function labelOfUrl(url) {
  const path = String(url ?? '').trim().replace(/[?#].*$/, '').replace(/[\\/]+$/, '');
  const name = (path.split(/[\\/:]/).pop() ?? '').replace(/\.git$/i, '').toLowerCase();
  return LABEL.test(name) ? name : null;
}

const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

// The repository of a folder: its top, and the outermost repository when it is a submodule.
function repositoryOf(start) {
  const top = git(start, ['rev-parse', '--show-toplevel']);
  if (!top) return null;
  let outer = resolve(top);
  for (let depth = 0; depth < 10; depth++) {
    const up = git(outer, ['rev-parse', '--show-superproject-working-tree']);
    if (!up) break;
    outer = resolve(up);
  }
  return { top: resolve(top), outer };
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
export function findProject(given = process.env.AINOFLOW_PROJECT_DIR || process.cwd()) {
  const notes = [];
  // The real path, as git reports it: without links, and on Windows with long names instead of short ones such as
  // RUNNER~1, so the search for the config stops at the repository's top.
  const start = existsSync(given) ? realpathSync.native(given) : resolve(given);
  const repository = existsSync(start) ? repositoryOf(start) : null;
  const configDir = configDirOf(start, repository?.outer);
  let config = null;
  if (configDir) {
    config = readJson(readFileSync(join(configDir, CONFIG_FILE), 'utf8'));
    if (config === undefined || config === null || typeof config !== 'object') {
      notes.push(`${join(configDir, CONFIG_FILE)} is not a JSON object, so it was not read`);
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
    else if (originLabel) { label = originLabel; labelFrom = same(repository.outer, repository.top) ? 'origin' : 'origin of the outer repository'; }
    if (originUrl && !originLabel && !label) notes.push('the repository name in origin is no valid label');
    const working = validLabel(config?.label);
    if (working && working !== label) notes.push(`${CONFIG_FILE} names the label "${working}", which counts only once it is committed; in force: ${label ? `"${label}"` : 'none'}`);
    const uncommitted = labelsOf(config).filter((name) => name !== label && !labelsOf(committed).includes(name) && name !== working);
    if (uncommitted.length) notes.push(`${CONFIG_FILE} names the label(s) ${uncommitted.map((name) => `"${name}"`).join(', ')}, which count only once committed`);
    if (!label) {
      return {
        root: configDir ?? repository.outer, configDir, repository: repository.outer, config, label: null, labelFrom: null, labels: new Set(), notes,
        problem: originUrl
          ? `The repository name in origin is no label (lowercase letters, digits, ".", "_", "-"): set "label" in ${CONFIG_FILE} and commit it.`
          : `This repository has no origin, so it names no label: add the remote origin, or set "label" in ${CONFIG_FILE} and commit it.`,
      };
    }
  }
  if (!label) {
    return {
      root: configDir, configDir, repository: null, config, label: null, labelFrom: null, labels: new Set(), notes,
      problem: `This folder is in no Git repository${configDir ? ` and ${CONFIG_FILE} names no valid label` : ` and has no ${CONFIG_FILE}`}, so it names no label and belongs to no project. Run the command in the project's folder.`,
    };
  }
  const labels = new Set([label, ...labelsOf(inForce)]);
  return { root: configDir ?? repository?.outer ?? null, configDir, repository: repository?.outer ?? null, config, label, labelFrom, labels, notes, problem: null };
}
