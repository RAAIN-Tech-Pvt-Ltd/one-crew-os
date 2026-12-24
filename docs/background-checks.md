# Slow checks in the background

Coding agents keep working while lint, types, tests and builds run, and come back to failures.

A coding agent that sits waiting for a build is wasted time. Choose once whether your slow steps hold it up.

```
onecrew standards set slowChecks background    # or: wait
onecrew standards update
```

Setup asks the same question. The default is `background`; a repository set up earlier keeps the value it has. Any value
other than `wait` or `background` is refused. `wait` runs the slow steps inline, which is what CI wants.

## What always waits

Secrets, protected files, document links and the other instant checks are never deferred. A commit or push is still
gated by checks.

## The local and CI contract

Local time is for the work; the full proof belongs to the machines. On this repository, measured:

| Where | Runs | Time |
| --- | --- | --- |
| An edit | the instant checks, scoped to the changed file | about a second |
| A commit or a stop | the instant set | a few seconds |
| `work done`, unchanged tree since a green full run | the recorded green run is the evidence, reused, not re-run | under a second |
| `work done`, anything changed | the instant set now; the full tier starts in the background and the evidence says **not verified by it yet** | a few seconds |
| CI, on every push and pull request | typecheck and the whole suite | its own minutes, not yours |

A green full tier is tied to a fingerprint of the tree it ran on, so it is believed only for exactly that tree: change
one file and it is stale, and the next close runs the instant checks and starts the full tier again. Nothing is
weakened: the full suite still runs for every change, in the background where you can keep working, and in CI. What a
person waits for locally is the instant honesty only, and each such path is budgeted to seconds.

## With `background`

- When an agent finishes a turn, your slow steps start in the background and it is told they are **not verified yet**.
- A pass is silent. A failure is reported to the next message, and blocks finishing until fixed or explained.
- A commit whose exact files already passed is not checked again. Change a file and the result no longer counts.
- The agent's instructions tell it to say whether it is waiting or continuing. Ask it to wait and it should.

| Command | Does |
| --- | --- |
| `onecrew checks start` | start them now (`--full` adds tests and builds) |
| `onecrew checks status` | running, passed or failed, and whether files changed since |
| `onecrew checks wait` | wait, then show the result |

## Every check a project defines

`onecrew checks list [project] [--category c]` lists what the projects declare, grouped as tests, e2e, lints, scripts,
migrations, tools and governance, each with its exact command. Nothing is invented: an item is there because a script,
a test suite or the standards kit defines it, and servers and watchers are left out.

`onecrew checks run [project] [--only a,b] [--category c] [--dry-run] [--yes]` runs them in order. `--only` takes ids
(`web/lint`) or the name alone (`lint`), and a name that matches nothing is an error. `--dry-run` prints the commands
and runs none. A check that changes things outside the project's files (a migration, a deploy, a seed) is **skipped**
unless you pass `--yes`, and the summary counts skipped checks on their own: a run with skips is never reported as all
passed. `checks status` shows the last run beside the background one. The exit code is 1 when any check failed.

Not built: the same operations in the local web interface.

## Limits

- One background run per project at a time; a newer one replaces the older one's result.
- A subagent can be asked to watch a run and fix failures; OneCrew OS does not start agents for this by itself, and
  handing a run to a different vendor's agent is not built.
- A result is for the files as they were. Editing while checks run makes it stale, and it says so.
