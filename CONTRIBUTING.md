# Contributing

## Setup

Node.js 20.12 or newer, npm and Git. There is nothing to install: the command uses Node's own modules only.

```bash
npm test            # the repository checks, then every test in test/
npm run test:pack   # pack, install the tarball globally into an empty prefix, run the installed ainoflow
```

These are the commands CI runs, on Ubuntu and Windows, with Node 20, 24 and 26. Tests never reach the Ainoflow
service: `test/world.fixture.mjs` is a stand-in that answers what a test sets.

## Code

- ES modules and Node's own modules only; no dependencies and no install scripts. `scripts/check-repo.mjs` fails
  otherwise.
- Every module in `lib/` has its test in `test/`, and every bug fix a test that fails without it.
- Nothing prints a key, a link secret or the address of `origin`; a link is written only to a private file.
- A command never uses the key of a label that is not the project's (`lib/project.mjs`).
- English in code, comments, messages, tests and documents; no real project or person in tests and examples.

The agent-facing version of these rules is `intelligence/rules/` (rendered into `AGENTS.md` by `intelligence sync`).

## The contract

The command names, their arguments, exit codes and JSON fields are specified in
[`ainoflow/ainoflow-skills`](https://github.com/ainoflow/ainoflow-skills) (`docs/specs/integration.md`, sections 4
to 9). A change to them is proposed there first, by a pull request, and announced in the shared Ainoflow channel.
A new command or field is added without breaking an old one; a break needs a major version.

## Changes

Branch from `main`, open a pull request, keep one change per pull request; the owner merges. Commit messages are
one line, capitalised, past tense. Add a line under `## [Unreleased]` in `CHANGELOG.md` for anything a user of the
command would notice.

## Releases

Only the owner releases. A release is a GitHub Release on `main`; `.github/workflows/release.yml` does the rest.

1. In a pull request, set `version` in `package.json` (`npm version --no-git-tag-version X.Y.Z`) and turn
   `## [Unreleased]` in `CHANGELOG.md` into `## [X.Y.Z] - <date>`.
2. After it merges, publish a GitHub Release tagged `vX.Y.Z` on `main`, or `vX.Y.Z-rc.N` marked as a prerelease.
3. The workflow checks that the tag matches `package.json` and the prerelease flag and lies on `main`, runs the
   tests and the pack check in a job that cannot authenticate to npm, and keeps the tested tarball. A second job,
   which runs only on a release and none of the project's code, publishes that tarball with provenance (`latest`,
   or `next` for a release candidate). A third points `next` at a final release unless `next` holds a candidate of
   a newer version.

Publishing uses npm trusted publishing (GitHub Actions OIDC): no npm token exists. It depends on the trusted
publisher configured for `@ainoflow/cli` on npmjs.com: organization `ainoflow`, repository `ainoflow-cli`, workflow
file `release.yml`, environment `npm`, and **Allow npm dist-tag** for the `next` job. The environment `npm` must exist
in the repository's settings before the first release, with deployments limited to tags `v*` and the owner as
required reviewer: npm checks the environment, not the event or the branch, so it is what keeps a branch's edited
copy of the workflow from publishing. npm accepts that configuration
only for a package that exists, so the first version is published once by the owner from the owner's own npm
account; a new configuration must publish within 2 days or it expires. Renaming the workflow file breaks publishing
until the configuration names the new file. `test/workflows.test.mjs` fails when a job that can authenticate to npm
could run on a pull request or runs anything of the project.
