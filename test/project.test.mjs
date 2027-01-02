import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isAbsolute } from 'node:path';
import { findProject, gitPath, labelOfUrl } from '../lib/project.mjs';

// Real repositories in a temporary folder; commits need a name, and a local submodule needs the file protocol.
const git = (cwd, ...args) => {
  const run = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'protocol.file.allow=always', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });
  assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
  return run.stdout.trim();
};
function scratch() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ainoflow-project-')));
  return { dir, at: (...parts) => join(dir, ...parts), done: () => rmSync(dir, { recursive: true, force: true }) };
}
function repository(dir, origin) {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  if (origin) git(dir, 'remote', 'add', 'origin', origin);
  writeFileSync(join(dir, 'README.md'), 'x\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'first');
  return dir;
}
const config = (dir, value) => { mkdirSync(join(dir, '.ainoflow'), { recursive: true }); writeFileSync(join(dir, '.ainoflow', 'config.json'), JSON.stringify(value)); };

test('the label of an address is its last segment without .git, lowercased, and never the address itself', () => {
  assert.equal(labelOfUrl('https://github.com/ainoflow/Ainoflow-CLI.git'), 'ainoflow-cli');
  assert.equal(labelOfUrl('git@github.com:ainoflow/ainoflow-cli.git'), 'ainoflow-cli');
  assert.equal(labelOfUrl('ssh://git@host:2222/group/sub/repo.name/'), 'repo.name');
  assert.equal(labelOfUrl('https://user:secret@example.com/org/project'), 'project');
  assert.equal(labelOfUrl('https://dev.azure.com/org/project/_git/Repo'), 'repo');
  assert.equal(labelOfUrl('C:\\repos\\Some_Repo'), 'some_repo');
  assert.equal(labelOfUrl('/srv/git/My Repo.git'), null);
  assert.equal(labelOfUrl(''), null);
});

test('every subfolder and worktree of a repository finds the label of its origin, with no config', () => {
  const s = scratch();
  try {
    const repo = repository(s.at('checkout'), 'https://github.com/acme/Demo.git');
    mkdirSync(join(repo, 'src', 'deep'), { recursive: true });
    const found = findProject(join(repo, 'src', 'deep'));
    assert.equal(found.label, 'demo');
    assert.equal(found.labelFrom, 'origin');
    assert.equal(found.root, repo);
    assert.equal(found.problem, null);
    assert.deepEqual([...found.labels], ['demo']);
    git(repo, 'worktree', 'add', '-q', s.at('worktree'));
    assert.equal(findProject(s.at('worktree')).label, 'demo');
  } finally { s.done(); }
});

test('a submodule finds the label of the outermost repository', () => {
  const s = scratch();
  try {
    const inner = repository(s.at('inner'), 'https://github.com/acme/library.git');
    const outer = repository(s.at('outer'), 'git@github.com:acme/product.git');
    git(outer, 'submodule', 'add', '-q', inner, 'vendor/library');
    const found = findProject(join(outer, 'vendor', 'library'));
    assert.equal(found.label, 'product');
    assert.equal(found.labelFrom, 'origin of the outer repository');
    assert.equal(findProject(inner).label, 'library');
  } finally { s.done(); }
});

test('without origin and without a label there is no project, and nothing is guessed', () => {
  const s = scratch();
  try {
    const repo = repository(s.at('local'));
    const found = findProject(repo);
    assert.equal(found.label, null);
    assert.equal(found.labels.size, 0);
    assert.match(found.problem, /no origin/);
    const plain = findProject(s.dir);
    assert.equal(plain.label, null);
    assert.match(plain.problem, /no Git repository/);
    const odd = repository(s.at('odd'), 'https://example.com/org/My%20Repo');
    assert.match(findProject(odd).problem, /origin is no label/);
  } finally { s.done(); }
});

test('in Git a label of the config counts once committed; a label only in the working tree is ignored with a note', () => {
  const s = scratch();
  try {
    const repo = repository(s.at('checkout'), 'https://github.com/acme/demo.git');
    config(repo, { version: 2, label: 'other', connections: [{ name: 'main', sessions: 'all' }, { name: 'intake', label: 'demo-intake', sessions: 'intake' }] });
    const edited = findProject(repo);
    assert.equal(edited.label, 'demo', 'the origin label stays in force');
    assert.deepEqual([...edited.labels], ['demo']);
    assert.match(edited.notes.join('\n'), /"other", which counts only once it is committed/);
    assert.match(edited.notes.join('\n'), /"demo-intake", which count only once committed/);
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'exception');
    const committed = findProject(join(repo, 'README.md', '..'));
    assert.equal(committed.label, 'other');
    assert.equal(committed.labelFrom, '.ainoflow/config.json');
    assert.deepEqual([...committed.labels].sort(), ['demo-intake', 'other']);
    assert.deepEqual(committed.notes, []);
  } finally { s.done(); }
});

test('outside Git the config is all there is, and a broken config is reported, not read', () => {
  const s = scratch();
  try {
    config(s.at('folder'), { version: 2, label: 'notes' });
    mkdirSync(s.at('folder', 'sub'));
    const found = findProject(s.at('folder', 'sub'));
    assert.equal(found.label, 'notes');
    assert.equal(found.labelFrom, '.ainoflow/config.json');
    assert.equal(found.root, s.at('folder'));
    mkdirSync(s.at('broken', '.ainoflow'), { recursive: true });
    writeFileSync(s.at('broken', '.ainoflow', 'config.json'), '{ not json');
    const broken = findProject(s.at('broken'));
    assert.equal(broken.label, null);
    assert.match(broken.notes.join('\n'), /not a readable JSON object/);
    mkdirSync(s.at('folder-config', '.ainoflow', 'config.json'), { recursive: true });
    assert.match(findProject(s.at('folder-config')).notes.join('\n'), /not a readable JSON object/, 'a folder in place of the file is a note, not a crash');
  } finally { s.done(); }
});

test('where Git cannot read the repository the label is not known, and an uncommitted label never counts', () => {
  const s = scratch();
  try {
    const repo = repository(s.at('checkout'), 'https://github.com/acme/alpha.git');
    config(repo, { version: 2, label: 'beta' });
    writeFileSync(join(repo, 'notes.txt'), 'x\n');
    assert.equal(findProject(repo).label, 'alpha');
    const missing = findProject(join(repo, 'nope'));
    assert.equal(missing.label, null);
    assert.match(missing.problem, /does not exist/);
    assert.match(findProject(join(repo, 'notes.txt')).problem, /is not a folder/);
    const inside = findProject(join(repo, '.git'));
    assert.equal(inside.label, null, 'inside .git the working-tree label is not taken');
    assert.match(inside.problem, /Git cannot read the repository of this folder/);
    assert.equal(findProject(join(repo, '.git', 'refs')).label, null);
  } finally { s.done(); }
});

test('GIT_* variables of the environment cannot point git at another repository or origin', () => {
  const s = scratch();
  const saved = { ...process.env };
  try {
    const repo = repository(s.at('checkout'), 'https://github.com/acme/alpha.git');
    mkdirSync(join(repo, 'src'));
    Object.assign(process.env, { GIT_DIR: s.at('none'), GIT_CEILING_DIRECTORIES: repo,
      GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.origin.url', GIT_CONFIG_VALUE_0: 'https://github.com/acme/beta.git' });
    const found = findProject(join(repo, 'src'));
    assert.equal(found.label, 'alpha');
    assert.equal(found.labelFrom, 'origin');
    assert.ok(isAbsolute(gitPath()), 'git is run by its full path, never from the working folder');
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    s.done();
  }
});

test('a submodule cannot bring a label of its own, not even a committed one', () => {
  const s = scratch();
  try {
    const inner = repository(s.at('inner'), 'https://github.com/acme/library.git');
    config(inner, { version: 2, label: 'gamma' });
    git(inner, 'add', '.');
    git(inner, 'commit', '-qm', 'a label of its own');
    const outer = repository(s.at('outer'), 'git@github.com:acme/product.git');
    git(outer, 'submodule', 'add', '-q', inner, 'vendor/library');
    const found = findProject(join(outer, 'vendor', 'library'));
    assert.equal(found.label, 'product');
    assert.deepEqual([...found.labels], ['product']);
    assert.equal(findProject(inner).label, 'gamma', 'in its own checkout the library is its own project');
  } finally { s.done(); }
});

test('a configuration is in force once committed in Git, and once it is a JSON object outside Git', () => {
  const s = scratch();
  try {
    const repo = repository(s.at('repo'), 'https://example.com/team/demo.git');
    assert.equal(findProject(repo).configured, false, 'no file');
    config(repo, { version: 2, label: 'demo' });
    assert.equal(findProject(repo).configured, false, 'written, not committed');
    assert.equal(findProject(repo).inForce, null);
    git(repo, 'add', '.ainoflow/config.json');
    git(repo, 'commit', '-qm', 'config');
    const committed = findProject(join(repo, '.ainoflow'));
    assert.equal(committed.configured, true);
    assert.equal(committed.inForce.label, 'demo');
    const outside = s.at('plain');
    config(outside, { version: 2, label: 'demo' });
    assert.equal(findProject(outside).configured, true);
    writeFileSync(join(outside, '.ainoflow', 'config.json'), '[1]');
    assert.equal(findProject(outside).configured, false, 'no object, no configuration');
  } finally { s.done(); }
});
