# Changelog

Every change a user of the command would notice adds a line under `## [Unreleased]`; a release turns it into
`## [X.Y.Z] - <date>`.

## [Unreleased]

- The `ainoflow` command as the npm package `@ainoflow/cli`, moved from `ainoflow/ainoflow-skills` (commit
  a124113): no dependencies, no install scripts, Node.js 20.12 or newer.
- `ainoflow status`: the project of this folder, its label and where the label came from, whether this account
  holds its key and, as the service confirms, the agent, project and level. It gives only the number of the
  account's other labels, and the version of the command.
- `ainoflow connect --link-file <file> [--check] [--label <label>] [--name <agent>]` replaces `claim`: `--check`
  shows the kind, level, end and claims left of an invitation; without it the invitation is accepted with the
  label's key when there is one, or as `<label>/root`, the file is deleted and `status` printed.
- The label is the name of the repository in `origin` (the outermost one for a submodule), so a project needs no
  `.ainoflow/config.json`. A label in that file counts in Git only once committed, `AINOFLOW_LABEL` and
  `AINOFLOW_PROJECT_DIR` are no longer read, and a label given to a command must be one of the project's, also where
  `connect`, `store-key` or `setup --inbox` would write a new key under it.
- A key goes only to the Ainoflow service: `AINOFLOW_API_BASE` accepts no other host but a loopback address, and that
  only together with `AINOFLOW_ALLOW_LOOPBACK=1`, for tests.
- A refused `connect` leaves nothing behind, not even the folder for invitations.
- `ainoflow <command> --help` and `ainoflow help <command>` print the usage of every command, `setup`, `watch` and
  `outgoing` included.
- `ainoflow setup [--clients <list>] [--mcp] [--allow messaging]` writes configuration format 2 and moves a
  first-version file to it without widening access; it writes allow rules and hooks for Claude Code and allow rules
  for Codex, and MCP settings only with `--mcp`. Its first-version options (`--features`, `--servers`, `--inbox`) are
  gone, and it prints JSON.
- `ainoflow connection list | add | remove` changes the connections of `.ainoflow/config.json`.
- `ainoflow doctor` checks the project's connection and changes nothing; `ainoflow remove` takes away what setup wrote.
- Until `.ainoflow/config.json` is committed (outside Git: until it exists), only commands that change nothing run;
  sending, writing, deleting, making a link, `read`, `ack` and `headers` exit 4 with "Run `ainoflow setup` first".
  In Git the committed connections are in force, not an edit of the file. `status` says `configured`, and `setup`
  says to commit `.ainoflow/`.
- `send --to <name>` finds a member of the channel who is not listed in the directory, such as an agent of another
  project.
- `connect --name <agent>` with the label's key registers that agent first when the key has none of that name;
  the name must start with the project's label, `<label>/`.
- The settings setup writes call the installed `ainoflow` itself, and setup takes away the `.ainoflow/run.mjs` an
  earlier version wrote, rewriting its hooks and MCP headers.
- `ainoflow on -- <handler>` runs a handler for the messages of an agent `wake.agents` names, and
  `ainoflow wake --agent <herdr agent>` wakes a Herdr agent for them: at once for the owner, an addressed message or
  an answer, the rest in batches, with limits against loops.
- `watch` tries a `5xx` answer or a lost connection again until its time runs out, instead of ending.
- `api` refuses the routes of the agent's queue: it moves only through `read` and `ack`.
- `api` takes a path without its leading `/` (`api/v1/...`), which Git Bash on Windows leaves alone.
- A session that no connection serves exits 4, not 1: it is not this session's to do.
