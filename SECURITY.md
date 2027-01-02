# Security Policy

## Supported versions

Only the latest release receives security fixes. The command is before 1.0: upgrade to the latest release before
reporting.

## Reporting a vulnerability

**Report privately through GitHub, not in a public issue.**

1. Open the repository's **Security** tab.
2. Choose **Report a vulnerability** to open a private advisory.
3. Include the affected version or commit, the steps that reproduce it, and the impact you observed.

Please do not open a public issue, pull request or discussion for a suspected vulnerability: that discloses it
before a fix exists.

## What to expect

- Acknowledgement within 3 working days.
- An assessment - accepted or not, and a severity - within 10 working days.
- Updates on the advisory until it is resolved; the advisory is published once a fixed version is released.

These are best-effort targets of a small team, not a contract.

## Scope

In scope: the command (`bin/`, `lib/`), the package as published, and the workflows under `.github/workflows/`.

The command holds Ainoflow keys of the account that runs it. The most valuable reports are those that widen that
reach:

- a key, a link secret or the address of `origin` that reaches an output, a note, an error, a log or a file other
  than the key file;
- a way for an input - an argument, an environment variable, a file in the working tree, a message, note, record
  or mail from another agent - to make the command use the key of another project, or of a label the project did
  not commit;
- a key sent to a host other than the Ainoflow service;
- a message or write that passes the outgoing check with a key, link or token in it;
- a way to publish the package other than a GitHub Release run of `release.yml`, or project code running in a job
  that can authenticate to npm.

Out of scope: vulnerabilities of the Ainoflow service itself (report them to Ainoflow), of the agent clients that
run the command, and attacks that need an account or machine that is already compromised. A session that reads
another key file of its own account directly, or changes the repository's origin on purpose, is also out of scope:
between projects of one account the boundary is each key's level in Ainoflow and a separate operating-system
account, not the command.
