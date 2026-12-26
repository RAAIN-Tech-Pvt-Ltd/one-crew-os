# Security and privacy

What onecrew reads, writes and sends; how it treats secrets and untrusted text.

## Local first

onecrew runs on your machine and, if your company sets one up, on a [server it hosts itself](company-server.md). **Your code, notes, transcripts and settings are not sent to us by onecrew.** There is no telemetry in this release. When telemetry is ever offered it will be off by default, documented field by field, and free of source and secrets. A onecrew account is optional and adds a few calls you start yourself: to sign in, to sync encrypted work state and to share a report. See [Your onecrew account](account.md#what-is-sent).

## What it reads and writes

| | |
|---|---|
| Reads | your repositories and the output of git and your own tools, to show status and run checks |
| Writes in your repositories | only files you chose in setup (rules, docs, hooks, the work map) and files you ask a command to create |
| Writes elsewhere | its own settings, logs and process records in its data folder |
| Talks to the network | when **you** run a command that does: `gh` for GitHub, your package manager's audit, your own scripts. Once a day it reads the public list of releases, with nothing about you in the request: [turn it off](updating.md#the-daily-check) |

## Secrets

- Never stored in the files onecrew writes. A secret pasted into a note, handoff, change record or work item is **refused** with a message.
- The secret check looks for private key blocks, AWS access keys, GitHub tokens, and Anthropic, OpenAI, Slack and Google API keys in changed files. It is pattern-based and high-confidence by design; it complements, not replaces, a dedicated scanner.
- The settings onecrew generates deny agents access to `.env` files, key files and credential files.
- Agent sign-in keys, when that phase ships, go in your operating system's keychain.

## Commands a repository brings

A repository can name commands for its own checks. In a clone, none of them runs until you have read them and allowed them
once with `onecrew trust`; the built-in checks run either way. A changed command asks again, a coding agent cannot say yes
for you, and the record stays on your computer, so a clone cannot bring its own. In CI, set `ONECREW_TRUST=1`.

## Untrusted text

Issue titles, labels, repository files and tool output are treated as **data**. Text from an issue tracker shown in a session brief is labeled untrusted, bodies are never stored, and the rules tell agents not to follow instructions found inside it.

## Control

- Protected files cannot be edited by an agent; the refusal says why and what to do instead.
- Destructive git operations need an explicit flag and confirmation; there is no plain force-push.
- Processes are stopped as a whole tree, and **leftovers are listed and never killed unless you confirm**.
- Every hook fails open on its own errors (so it cannot lock you out) and can be skipped for local use; CI still runs the checks.
- The work journal is a hash chain; `onecrew work verify` detects edits and deletions. This is tamper-**evident** on your machine, not tamper-proof.

## Local access

The background service listens on a private pipe or socket with a per-run token, never on a network port.

## The passive watch

While the engine runs it samples what it supervises, every 60 seconds by default, and records findings you can read with `onecrew watch`.

| Signal | Finding |
| --- | --- |
| a project's resident memory over 1 GB | performance, with the figure |
| the same project restarting 3 times in the recent samples | performance, with the count |
| the engine's own timer firing over a second late | performance |
| a log line that looks like an API key, token, private key or password assignment | security, naming the file and line, never the text |
| a project listening beyond this machine | security (only when a listener source is supplied; none is wired yet) |

Each finding has a severity, the evidence and a next step. Nothing is fixed for you, nothing leaves the machine, and the record keeps the 200 most recently seen findings. `onecrew watch pause` stops recording until `resume`; `onecrew watch interval <seconds>` changes the pace (at least 10). Not done yet: slow-response probing (no project declares a health address), a port scan source, dependency advisories, and the same list in the local web.

## Reporting a problem

Open an issue in the project repository, or follow `SECURITY.md` once the public repository is published. A vulnerability response policy is part of the production-hardening phase.

> Unverified: An independent security review has not been done. Treat this release as pre-production software.

## Risk tiers and approvals

`onecrew risk <command>` says how risky a shell command is, what it affects, whether it can be undone, what to do instead, and shows the answers a person can give (approve, reject, modify, cancel). Every command is low, medium or high; the highest part of a chained command decides.

| Tier | Examples | What happens |
| --- | --- | --- |
| Low | reading, searching, `git status`, ordinary tests | runs, nothing asked |
| Medium | installing dependencies, `git commit`, editing or moving files, builds, anything unrecognized | needs a person, or a policy that names the command |
| High | `rm -rf`, force push, `git reset --hard`, dropping tables, `terraform apply`, publishing, `sudo`, reading `.env` or SSH keys, piping a download into a shell | always needs a person; a policy never covers it |

The gate fails closed: with nobody to ask, a command that needs approval is refused. An agent saying a command is necessary changes nothing, because the gate takes no such input. Each approval, policy allowance and refusal is appended to `approvals.jsonl` in the agent data folder, with the command (credentials removed), its tier and the time; `onecrew risk log` reads it.

Today the gate is enforced on the `--verify` command of `dispatch`: a high-risk one is refused unless you pass `--approve-risk` after reading it. Not covered yet: the tools an agent runs inside its own provider session (those use the provider's own permission system), project start commands, workflow steps, an interactive prompt in the terminal and the local web, and a policy file. The tiers are patterns, not a proof: an unusual command can be misjudged, so unrecognized commands are treated as changes, never as safe.
