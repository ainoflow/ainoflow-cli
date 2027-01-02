#!/usr/bin/env node
// Checks what a test cannot, over every file Git tracks or would track: the package has no dependencies and no
// install scripts, the command's code imports only Node's own modules and its own files, every module has its test,
// and no file holds a credential, a home path or a word in another language than English.
//   node scripts/check-repo.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const listed = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' });
if (listed.status !== 0) { console.error(`git ls-files failed: ${listed.stderr}`); process.exit(1); }
const files = listed.stdout.split('\0').filter((path) => path && existsSync(join(root, path))).sort();
const read = (path) => readFileSync(join(root, path), 'utf8');

// The package: what a machine's maintainer installs runs nothing at install and brings nothing else along.
const manifest = JSON.parse(read('package.json'));
for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies']) {
  if (manifest[field] !== undefined) problems.push(`package.json has ${field}: the command has none`);
}
for (const name of ['preinstall', 'install', 'postinstall', 'prepare', 'preprepare', 'postprepare', 'prepack', 'postpack']) {
  if (manifest.scripts?.[name]) problems.push(`package.json has the script "${name}": the package has no install or pack scripts`);
}
if (!manifest.engines?.node) problems.push('package.json names no engines.node');
for (const [name, path] of Object.entries(manifest.bin ?? {})) {
  if (!files.includes(path)) problems.push(`package.json bin ${name} points at ${path}, which is not in the repository`);
  else if (!read(path).startsWith('#!/usr/bin/env node\n')) problems.push(`${path} does not start with #!/usr/bin/env node`);
}

// The command's code: Node's own modules and its own files only, and a test for every module and script.
const code = files.filter((path) => /^(bin|lib)\/.+\.mjs$/.test(path));
for (const path of code) {
  // `import x from 'y'`, `export ... from 'y'`, a bare `import 'y'` and `import('y')`; an import of a computed name
  // cannot be read here, and the command's own dispatch is the only one.
  const imports = /(?:^|[\s;])(?:import|export)\s[^'"()]*?from\s*['"]([^'"]+)['"]|(?:^|[\s;])import\s*['"]([^'"]+)['"]|\bimport\(\s*['"`]([^'"`]+)['"`]|\brequire\(\s*['"`]([^'"`]+)['"`]/gm;
  for (const match of read(path).matchAll(imports)) {
    const specifier = match.slice(1).find(Boolean);
    if (!specifier.startsWith('node:') && !specifier.startsWith('./') && !specifier.startsWith('../')) problems.push(`${path} imports "${specifier}": only node: modules and the command's own files`);
  }
}
const untested = ['scripts/test.mjs', 'scripts/check-repo.mjs', 'scripts/pack-smoke.mjs', 'bin/ainoflow.mjs'];
for (const path of files.filter((p) => /^(lib|scripts)\/[^/]+\.mjs$/.test(p) && !untested.includes(p))) {
  const test = `test/${path.split('/')[1].replace(/\.mjs$/, '.test.mjs')}`;
  if (!files.includes(test)) problems.push(`${path} has no test (${test})`);
}

// No credential, link, home path or Cyrillic word in any file of this public repository.
const secret = [
  ['an Ainoflow key', /akv1\.(?!example)[\w.-]{12,}/],
  ['an Ainoflow link', /\b(alnk|aonb)_[0-9a-f]{32,}/],
  ['a GitHub token', /\b(gh[pousr]_\w{20,}|github_pat_\w{20,})/],
  ['an npm token', /\bnpm_[A-Za-z0-9]{30,}/],
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['a home path', /(\/home\/[a-z][\w-]*\/|\/Users\/[A-Za-z][\w-]*\/|[A-Z]:\\Users\\[A-Za-z])/],
  ['a word in another language than English', /[\u0400-\u04FF]/],
];
for (const path of files.filter((p) => !/\.(png|jpg|gif|ico|tgz)$/.test(p))) {
  const text = read(path);
  for (const [what, pattern] of secret) if (pattern.test(text)) problems.push(`${path} holds ${what}`);
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Repository checks passed (${files.length} files).`);
