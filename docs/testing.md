# Testing and verification

Find your tests, run the right tier, orchestrate end-to-end runs, and record the evidence.

`onecrew tests` finds the tests your projects already declare, runs the tier you ask for, and records each run as evidence.

| Command | Does |
| --- | --- |
| `onecrew tests list` | every suite: project, tier, runner, whether the project declared it or onecrew offers its ecosystem's standard command |
| `onecrew tests` | the suites the working changes can affect (the default, `--changed`) |
| `onecrew tests --unit`, `--integration`, `--e2e`, `--all` | one tier, or everything |
| `onecrew tests --only <suite or project>` | just those |
| `onecrew tests advise` | the narrowest tier that would prove the current change, and why |
| `onecrew tests history` | the last runs recorded on this machine |

## What it finds

Declared scripts first: npm, pnpm, yarn and bun `test` scripts (Vitest, Jest, Playwright, Cypress, Mocha, node:test), VS Code tasks, Makefile, justfile and script files. When a project declares no test script, the standard command of its ecosystem: pytest, `go test`, `cargo test`, `dotnet test`, `flutter test`, Gradle and Maven. Watchers and coverage reporters are not test runs and are left out. Nothing is executed while finding.

## Evidence

Each suite records its command, exit code, duration and the counts read from the runner's output (passed, failed, skipped). The summary says how many suites passed, failed, were flaky or were skipped, and **a suite that did not run is skipped, never passed**. If no suite ran, onecrew says nothing was proven.

## Changed-only selection, with safeguards

`--changed` runs the suites of the projects whose files changed. It is partial and says so, because it can miss an effect through a dependency. So:

- suites that failed or were flaky last time always run;
- a change to shared configuration (lockfiles, `package.json`, `tsconfig`, CI, `.onecrew/`) runs everything;
- on the base branch everything runs.

## Flaky tests

Retries happen only when you configure them (`onecrew standards set tests.retries 1`). Every attempt is recorded, and a suite that passes only after a retry is reported as **flaky**, never as a clean pass.

## End-to-end runs

Tell onecrew which services the end-to-end suites need and how to know they are up:

```
onecrew standards set tests.e2e.needs web,api
onecrew standards set tests.e2e.url http://localhost:3000
```

`onecrew tests --e2e` then starts the ones that are not already running through your workspace, waits until the URL answers, runs the suites, and stops only what it started.

> Note: End-to-end orchestration is built but not yet covered by an automated test.

## Browser performance capture

```
onecrew perf capture http://localhost:3000 [--out <folder>]
onecrew perf analyze <folder> --agent "<command>"
```

`capture` loads the page in the Chrome, Chromium or Edge you already have (headless, a throwaway profile; or set `ONECREW_BROWSER`) and saves what DevTools would show: metrics, a performance trace, a screenshot, and the console and network records. `result.json` lists every file with its path and sha256, and the summary names the slowest requests and the longest main-thread tasks. `analyze` hands those files to the agent command you give (the prompt, which names every file, goes on its stdin) and stores the answer in `analysis.md` beside the evidence. It refuses files that changed since the capture. The reading and the analysis are advisory: leads to verify in DevTools, not findings. Nothing is sent anywhere unless your agent command does it.

Not done: capturing a running project by name (give its address), a built-in agent instead of a command, and CPU throttling or network conditions.

## Test integrity

`onecrew review` flags deleted tests, skips, `.only` and removed assertions in a diff.

## Later

Coverage summaries and a ratchet that may only improve, accessibility and visual checks in end-to-end runs, and API contract drift checks.
