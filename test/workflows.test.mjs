import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const workflow = (name) => readFileSync(join(root, '.github', 'workflows', name), 'utf8').replace(/\r\n/g, '\n');

// Just enough YAML for these two files, which keep to one form: two-space indents, a job's keys at four spaces, its
// steps as "      - " items, and a run either on its line or as a "|" block.
const section = (text, key, indent) => {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => line === `${' '.repeat(indent)}${key}:` || line.startsWith(`${' '.repeat(indent)}${key}: `));
  if (at < 0) return null;
  const body = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() && line.length - line.trimStart().length <= indent) break;
    body.push(line);
  }
  return body.join('\n');
};
const entries = (text, indent) => Object.fromEntries((text ?? '').split('\n')
  .filter((line) => line.length - line.trimStart().length === indent && /^\s*[\w-]+:/.test(line))
  .map((line) => { const [, key, value] = line.trim().match(/^([\w-]+):\s*(.*?)(?:\s+#.*)?$/); return [key, value]; }));
function jobs(text) {
  const all = section(text, 'jobs', 0);
  const names = all.split('\n').filter((line) => /^ {2}[\w-]+:$/.test(line)).map((line) => line.trim().slice(0, -1));
  return Object.fromEntries(names.map((name) => {
    const body = section(all, name, 2);
    const steps = (section(body, 'steps', 4) ?? '').split(/\n(?= {6}- )/).filter((step) => step.trim()).map((step) => {
      const lines = step.split('\n').map((line) => line.replace(/^ {6}- /, '        '));
      const uses = lines.find((line) => /^ {8}uses: /.test(line))?.trim().slice(6);
      const at = lines.findIndex((line) => /^ {8}run: /.test(line));
      let run;
      if (at >= 0) {
        const inline = lines[at].trim().slice(5);
        run = inline === '|' ? lines.slice(at + 1).filter((line) => line.length === 0 || line.startsWith('          ')).map((line) => line.slice(10)).join('\n').trim() : inline;
      }
      return { name: lines.find((line) => /^ {8}name: /.test(line))?.trim().slice(6), uses, run, text: step };
    });
    return [name, { body, permissions: entries(section(body, 'permissions', 4), 6), if: entries(body, 4).if, needs: entries(body, 4).needs, steps }];
  }));
}

const release = workflow('release.yml');
const releaseJobs = jobs(release);

test('only the jobs that write to npm can authenticate to it, and neither runs on a pull request', () => {
  assert.deepEqual(Object.keys(entries(section(release, 'on', 0), 2)).sort(), ['pull_request', 'release']);
  assert.match(section(release, 'on', 0), /release:\n {4}types: \[published\]/);
  assert.deepEqual(entries(section(release, 'permissions', 0), 2), { contents: 'read' });
  assert.doesNotMatch(release, /secrets\.|NODE_AUTH_TOKEN|NPM_TOKEN/, 'no token of any kind');
  for (const [name, job] of Object.entries(releaseJobs)) assert.ok(section(job.body, 'permissions', 4) !== null, `${name} sets its own permissions`);
  const canPublish = Object.entries(releaseJobs).filter(([, job]) => job.permissions['id-token'] !== undefined).map(([name]) => name);
  assert.deepEqual(canPublish.sort(), ['next', 'npm']);
  for (const name of canPublish) {
    assert.match(releaseJobs[name].if, /^github\.event_name == 'release'( && [^|]+)?$/, `${name} runs only on a release`);
    assert.equal(entries(releaseJobs[name].body, 4).environment, 'npm', `${name} runs in the protected environment npm trusted publishing names`);
  }
  assert.match(releaseJobs.package.body, /ref: \$\{\{ github\.event\.release\.tag_name && format\('refs\/tags\/\{0\}'/, 'the tag is checked out by its full name');
  assert.doesNotMatch(releaseJobs.package.body, /registry-url|id-token/, 'the job that runs the project cannot reach npm as the package');
});

test('the jobs that can publish run nothing of the project, and publish the tarball the package job tested', () => {
  const { npm, next, package: checks } = releaseJobs;
  const install = 'set -euo pipefail\nnpm install -g "npm@$NPM_VERSION"\nnpm --version';
  assert.equal(npm.needs, 'package');
  // The whole lists: any other action or command would run beside the right to publish.
  assert.deepEqual(npm.steps.flatMap((step) => (step.uses ? [step.uses.split('@')[0]] : [])), ['actions/setup-node', 'actions/download-artifact']);
  assert.deepEqual(npm.steps.flatMap((step) => (step.run ? [step.run] : [])), [install,
    'set -euo pipefail\nnpm publish "$RUNNER_TEMP/package/ainoflow-cli-$VERSION.tgz" \\\n  --ignore-scripts --provenance --access public --tag "$CHANNEL"']);
  assert.deepEqual(next.steps.flatMap((step) => (step.uses ? [step.uses.split('@')[0]] : [])), ['actions/setup-node']);
  const moves = next.steps.flatMap((step) => (step.run ? [step.run] : []));
  assert.equal(moves[0], install);
  assert.equal(moves.length, 2);
  assert.doesNotMatch(moves[1], /\bnpm (ci|test|run|install|exec)\b|\bnpx\b|node (scripts|lib|bin)\//);
  const upload = checks.steps.findIndex((step) => step.uses?.startsWith('actions/upload-artifact'));
  const pack = checks.steps.findIndex((step) => step.run === 'npm run test:pack -- "$RUNNER_TEMP/package"');
  const tests = checks.steps.findIndex((step) => step.run === 'npm test');
  assert.ok(tests >= 0 && pack > tests && upload > pack, 'tested, then packed and run, then uploaded');
  const download = npm.steps.find((step) => step.uses?.startsWith('actions/download-artifact'));
  assert.match(download.text, /name: npm-package/);
  assert.match(checks.steps[upload].text, /name: npm-package/);
});

const bash = process.platform === 'win32' ? null : spawnSync('bash', ['--version']).status === 0;
const script = (job, name) => releaseJobs[job].steps.find((step) => step.name === name).run;
const git = (cwd, ...args) => assert.equal(spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'init.defaultBranch=main', ...args], { cwd }).status, 0, `git ${args.join(' ')}`);

test('a release tag must be vX.Y.Z or vX.Y.Z-rc.N, match package.json and the prerelease flag, and be on main', { skip: !bash && 'needs bash' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'ainoflow-release-'));
  try {
    const origin = join(dir, 'origin.git');
    const work = join(dir, 'work');
    git(dir, 'init', '-q', '--bare', origin);
    git(dir, 'clone', '-q', origin, work);
    writeFileSync(join(work, 'package.json'), JSON.stringify({ name: '@ainoflow/cli', version: '1.2.3' }));
    git(work, 'add', '.');
    git(work, 'commit', '-qm', 'first');
    git(work, 'push', '-q', 'origin', 'HEAD:main');
    const decide = (tag, prerelease) => {
      const output = join(dir, `output-${Math.random()}`);
      writeFileSync(output, '');
      const run = spawnSync('bash', ['-c', script('package', 'Determine the version')], { cwd: work, encoding: 'utf8',
        env: { ...process.env, EVENT: 'release', RELEASE_TAG: tag, RELEASE_PRERELEASE: String(prerelease), GITHUB_OUTPUT: output } });
      return { status: run.status, stderr: run.stderr, output: readFileSync(output, 'utf8') };
    };
    const candidate = decide('v1.2.3-rc.2', true);
    assert.equal(candidate.status, 0, candidate.stderr);
    assert.equal(candidate.output, 'version=1.2.3-rc.2\nchannel=next\n');
    assert.equal(decide('v1.2.3', false).output, 'version=1.2.3\nchannel=latest\n');
    assert.match(decide('v1.2.4', false).stderr, /base 1\.2\.4 does not match package\.json 1\.2\.3/);
    assert.match(decide('v1.2.3', true).stderr, /prerelease=true, which does not match/);
    assert.match(decide('v1.2.3-rc.0', true).stderr, /must be vX\.Y\.Z or vX\.Y\.Z-rc\.N/);
    assert.match(decide('1.2.3', false).stderr, /must be vX\.Y\.Z/);
    git(work, 'commit', '-q', '--allow-empty', '-m', 'not on main');
    assert.match(decide('v1.2.3', false).stderr, /is not on main/);
    const dry = spawnSync('bash', ['-c', script('package', 'Determine the version')], { cwd: work, encoding: 'utf8', env: { ...process.env, EVENT: 'pull_request', GITHUB_OUTPUT: join(dir, 'dry') } });
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(readFileSync(join(dir, 'dry'), 'utf8'), 'version=1.2.3\nchannel=none\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a final release points next at itself, unless next holds a candidate of a newer version', { skip: !bash && 'needs bash' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'ainoflow-next-'));
  try {
    // A stand-in npm that answers `view` with the tags given and records every `dist-tag`.
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'bin', 'npm'), `#!/usr/bin/env bash\nif [ "$1" = view ]; then [ -n "$TAGS" ] || exit 1; printf '%s' "$TAGS"; else echo "$*" >> "${join(dir, 'moves')}"; fi\n`);
    chmodSync(join(dir, 'bin', 'npm'), 0o755);
    const move = (tags, version) => {
      rmSync(join(dir, 'moves'), { force: true });
      const run = spawnSync('bash', ['-c', script('next', 'Point next at the final release')], { encoding: 'utf8',
        env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, TAGS: tags === null ? '' : JSON.stringify(tags), VERSION: version } });
      let moved = '';
      try { moved = readFileSync(join(dir, 'moves'), 'utf8').trim(); } catch { /* none */ }
      return { status: run.status, moved };
    };
    assert.deepEqual(move({ latest: '1.2.3', next: '1.2.3-rc.2' }, '1.2.3'), { status: 0, moved: 'dist-tag add @ainoflow/cli@1.2.3 next' });
    assert.deepEqual(move({ latest: '1.2.3' }, '1.2.3'), { status: 0, moved: 'dist-tag add @ainoflow/cli@1.2.3 next' });
    assert.deepEqual(move({ latest: '1.2.3', next: '1.10.0-rc.1' }, '1.2.3'), { status: 0, moved: '' }, 'a newer candidate stays');
    assert.deepEqual(move({ latest: '1.10.0', next: '1.9.0-rc.1' }, '1.10.0'), { status: 0, moved: 'dist-tag add @ainoflow/cli@1.10.0 next' });
    assert.deepEqual(move({ latest: '1.2.3', next: '1.2.3' }, '1.2.3'), { status: 0, moved: '' });
    assert.notEqual(move(null, '1.2.3').status, 0, 'an unreadable tag stops, and nothing moves');
    assert.equal(move(null, '1.2.3').moved, '');
    assert.notEqual(move({ next: '1.2.3-rc.1' }, '1.2.3').status, 0, 'an answer without latest is not the package\'s tags');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('every change is tested on Ubuntu and Windows, packed, installed and run, with read access only', () => {
  const text = workflow('test.yml');
  assert.deepEqual(entries(section(text, 'permissions', 0), 2), { contents: 'read' });
  const { test: job } = jobs(text);
  assert.match(job.body, /os: \[ubuntu-latest, windows-latest\]/);
  assert.match(job.body, /node: \['20', /, 'the oldest Node that engines allows');
  const engines = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).engines.node;
  assert.equal(engines, '>=20.12');
  assert.deepEqual(job.steps.flatMap((step) => (step.run ? [step.run] : [])), ['npm test', 'npm run test:pack']);
  assert.doesNotMatch(text, /secrets\./);
});
