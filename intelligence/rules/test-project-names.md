# Project Name Hygiene

> **No real project, person or account is named in code, tests, fixtures or examples.** The command serves every
> project the same way; it never knows one by name.

## FORBIDDEN

- A real project's name, label or agent name in `lib/`, `test/`, `scripts/` or examples, in any case variant.
- A real person's name, email address, home folder or machine path anywhere in the repository.
- Attributing an observation to a real project in a comment ("seen in <project>"): keep the fact, drop the name.

## REQUIRED

- Placeholders: project and label `demo`, another project `other`, agents `demo/root` and `demo/t2`, hosts
  `example.com`, keys `akv1.example-...`, paths under a temporary folder.
- `<label>` and `<project>` in docs and help text.

Naming the products of this family - Ainoflow, `ainoflow/ainoflow-skills`, Intelligence, Herdr, the clients the
command supports - is fine: they are what the command works with.
