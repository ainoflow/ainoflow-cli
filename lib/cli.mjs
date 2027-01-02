#!/usr/bin/env node
// ainoflow <command> [arguments]: the one command of Ainoflow for coding agents, installed once per machine from the
// npm package @ainoflow/cli. It finds this folder's project and the label of its key, picks the session's connection,
// its key and the policy in force, runs the command, prints JSON on stdout and notes on stderr, and exits 0 done,
// 1 error, 2 refused by a check, 3 nothing there, 4 not this session's to do. It never prints a key.
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { usageOf, version } from './about.mjs';
import { Stop, stop } from './keyfile.mjs';

const here = dirname(fileURLToPath(import.meta.url));

// Commands that are scripts of their own, run as they were before the command existed.
const SCRIPTS = ['headers', 'watch', 'listening', 'outgoing', 'store-key'];
// The other commands, by the module that holds them.
export const COMMANDS = {
  status: 'status.mjs',
  connect: 'connect.mjs',
  api: 'api.mjs',
  ...Object.fromEntries(['whoami', 'agent', 'channels', 'directory', 'history', 'read', 'ack', 'send', 'channel', 'link'].map((name) => [name, 'messaging.mjs'])),
  memory: 'content.mjs',
  data: 'content.mjs',
  files: 'content.mjs',
  inbox: 'inbox.mjs',
  connection: 'connection.mjs',
  setup: 'setup.mjs',
  remove: 'setup.mjs',
  doctor: 'doctor.mjs',
  on: 'on.mjs',
  wake: 'on.mjs',
};

export const usage = `Usage: ainoflow <command> [arguments]
  ${[...Object.keys(COMMANDS), ...SCRIPTS].join(', ')}
Start with: ainoflow status. Each command says more with ainoflow <command> --help.`;

// The module that holds a command, or undefined for a name that is no command.
const fileOf = (name) => (SCRIPTS.includes(name) ? `${name}.mjs` : Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined);
// Whether the arguments ask for help: --help or -h before a -- that ends the options.
const asksHelp = (args) => {
  const end = args.indexOf('--');
  return (end < 0 ? args : args.slice(0, end)).some((arg) => arg === '--help' || arg === '-h');
};

export async function main(argv = process.argv) {
  const [name] = argv.splice(2, 1);
  const args = argv.slice(2);
  if (!name || name === '--help' || name === '-h' || (name === 'help' && !args.length)) { console.log(usage); return 0; }
  if (name === '--version' || name === 'version') { console.log(version()); return 0; }
  // ainoflow <command> --help and ainoflow help <command> print the usage at the top of the command's module.
  const asked = name === 'help' ? args[0] : name;
  const file = fileOf(asked);
  if (!file) stop(`Unknown command "${asked}".\n${usage}`);
  if (name === 'help' || asksHelp(args)) { console.log(usageOf(file)); return 0; }
  const module = await import(pathToFileURL(join(here, file)).href);
  return SCRIPTS.includes(name) ? undefined : module.run(name, args);
}

// Runs the command line and sets the exit code; bin/ainoflow.mjs calls it, and so does the .ainoflow/run.mjs an earlier
// setup wrote into a project, until setup takes it away.
export async function runCli(argv = process.argv) {
  try {
    const code = await main(argv);
    if (typeof code === 'number') process.exitCode = code;
  } catch (error) {
    if (error instanceof Stop) { console.error(error.message); process.exitCode = error.code; }
    else { console.error(`Failed: ${error.message}`); process.exitCode = 1; }
  }
}

// Run directly (node lib/cli.mjs), including through a link, as npm installs a command on Linux and macOS.
const isMain = () => {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (process.argv[1] && isMain()) await runCli();
