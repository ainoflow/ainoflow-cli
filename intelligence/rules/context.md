# The ainoflow command (ainoflow/ainoflow-cli)

One command per machine, `ainoflow`, published as the npm package `@ainoflow/cli`, with which the coding agents
of any project use Ainoflow: messaging, memory, data, files and mail. An agent runs `ainoflow <command>` in its
project's folder; the command finds the project, reads the key of the project's label from the account's private
file `~/.config/ainoflow/<label>.env`, calls the Ainoflow REST API, prints JSON on stdout and notes on stderr.
`ainoflow status` says whether the project is connected; `ainoflow connect` accepts an invitation.

**A project never takes another project's key by mistake.** The command exists because agents took keys of other
projects. The label is the name in `origin` of the working folder's repository (`lib/project.mjs`; no variable picks
the folder); an exception in `.ainoflow/config.json` counts in Git only once committed and never from a submodule;
where Git cannot read the repository there is no label; git runs by its full path without `GIT_*` variables; a label
given to a command must be one of the project's. A change that lets an input - an environment variable, an argument,
a file in the working tree, a message from an agent - choose another project's key is a Critical finding. The
boundary against a session that means to read another key file is the key's level and a separate operating-system
account, not this command.

**Nothing changes before a committed choice.** Until `.ainoflow/config.json` is committed (outside Git: until it
exists) the project has no connection: the REST client (`lib/client.mjs`) sends nothing but GET, and `read`, `ack`,
`files link` and `headers` stop too, with exit 4. In Git the connections in force are the committed ones, never an
edit of the working tree. A command that changes something without going through a session context with
`mayChange` is a Critical finding (contract section 5.6).

**The key never leaves its file.** No output, note, error, log, commit or test name holds a key, a link secret or
the address of `origin` (it may carry a credential). Links are written only to private files. Outside CI the
environment is never read for the key.

**The contract lives in `ainoflow/ainoflow-skills`.** Command names, arguments, exit codes and JSON fields are the
public contract: `docs/specs/integration.md` (sections 4 to 9) and `docs/decisions/0001-integration-approach.md`
there. A change to the contract is proposed there by a pull request, with a message in the shared Ainoflow
channel, before it is built here. A new command or field is added without breaking an old one; a break needs a
major version.

## Layout

```
bin/ainoflow.mjs     the command npm installs; starts lib/cli.mjs
lib/cli.mjs          dispatch by command name, --help, --version, exit codes
lib/about.mjs        the version, and each command's usage: the comment at the top of its module
lib/project.mjs      the project of a folder: label from origin or the committed config, its labels
lib/keyfile.mjs      key files, labels given to commands, the listener lock
lib/client.mjs       the REST client: retries of what may pass, refusals, only the Ainoflow host
lib/session.mjs      a command's context: connection, key, agent, policy in force
lib/config.mjs       .ainoflow/config.json format 2, migration from format 1, committed policy
lib/status.mjs       ainoflow status
lib/connect.mjs      ainoflow connect
lib/messaging.mjs lib/content.mjs lib/inbox.mjs lib/api.mjs   commands by area
lib/guard.mjs lib/outgoing.mjs    the outgoing check, inside every send and write
lib/watch.mjs lib/listening.mjs   the listener and the Claude Code Stop hook
lib/on.mjs lib/listener.mjs       on and wake: a handler or a Herdr agent for new messages; the shared lock and wait
lib/setup.mjs        ainoflow setup and remove: configuration format 2 and what it writes for each client
lib/clients.mjs      what setup writes for Claude Code and Codex, recognised by its exact form
lib/connection.mjs lib/doctor.mjs   the connections of the config; the read-only check of a project
lib/headers.mjs lib/store-key.mjs
test/                one test file per module; world.fixture.mjs is the stand-in service
scripts/             test runner, repository checks, pack smoke, release helpers
```

## Invariants

- The package has no dependencies and no install scripts (`preinstall`, `install`, `postinstall`, `prepare`). It
  never writes into its own folder and never updates itself: on servers root installs it, agents only run it.
- Node built-ins only, ES modules, the Node version `engines` names; CI runs Ubuntu and Windows.
- Exit codes: 0 done, 1 error with the service's refusal, 2 refused by a check, 3 nothing there, 4 another
  session's to do.
- Tests never reach the real service: they use `test/world.fixture.mjs`, and a test of one script runs in a project
  folder of its own (`projectFolder`), never in the repository it runs from. Child processes get
  `CLAUDE_CODE_SESSION_ID`, `HERDR_PANE_ID`, `HC_TERMINAL_ID`, `CI` and `AINOFLOW_*` cleared, or they pick up the
  developer's session.
- Every module in `lib/` has its test in `test/`; `scripts/check-repo.mjs` checks it, and that no file holds a
  credential or a home path.

## Traps

- A command module that imports from `lib/cli.mjs` while `cli.mjs` awaits it dies with exit 13 (unsettled
  top-level await); shared code goes in a module of its own, as `session.mjs` does.
- One reader per agent is enforced by the service: a newer events request of the same agent releases an older
  long-poll with `[]`.
- In a JavaScript template literal `\b` is a backspace, not a word boundary; a backtick inside one ends it.
- Gate a commit on the exit code of the test run itself, never on a `grep` of its output.
- A stand-in on a loopback address needs `AINOFLOW_ALLOW_LOOPBACK=1` beside `AINOFLOW_API_BASE`, or no key goes there.
- Creation routes (agents, links, channels) share 60 per hour per key: those calls pass `retryLimited: false`.

## Commands

```
npm test                  the repository checks, then every test
npm run test:pack         pack, install the tarball into an empty folder, run the installed ainoflow
node lib/cli.mjs status   the command from a checkout
```
