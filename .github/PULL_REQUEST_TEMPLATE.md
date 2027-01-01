<!-- See CONTRIBUTING.md for setup and the rules of the code. -->

## What changed

## Why

## Manual Verification

## Checks

Both run in CI on Ubuntu and Windows and must be green locally before review:

- [ ] `npm test`
- [ ] `npm run test:pack`

## Non-negotiables

- [ ] No output, note, error, log, test or commit holds a key, a link secret or the address of `origin`.
- [ ] No input makes the command use another project's key by mistake.
- [ ] No dependency and no install script; the command writes nothing into its own folder.
- [ ] A change of a command, argument, exit code or JSON field is in the contract in `ainoflow/ainoflow-skills` first.
- [ ] One change per pull request; every bug fix has a test that fails without it.
- [ ] `CHANGELOG.md` has a line under `## [Unreleased]` when a user of the command would notice.
