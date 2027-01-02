// What the command says about itself: its version, and the usage of each command. The usage is the comment at the
// top of the module that holds the command, so what --help prints is the text kept beside the code, and it is read
// from the installed package, where an agent cannot be pointed at a file.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// The version of the installed package.
export const version = () => JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')).version;

// The comment at the top of lib/<file>, without its comment marks: every line up to the first that is not a comment,
// after a first line that starts the file as a script.
export function usageOf(file) {
  const lines = readFileSync(join(here, file), 'utf8').split(/\r?\n/);
  if (lines[0]?.startsWith('#!')) lines.shift();
  const end = lines.findIndex((line) => !line.startsWith('//'));
  return lines.slice(0, end < 0 ? lines.length : end).map((line) => line.replace(/^\/\/ ?/, '')).join('\n');
}
