# Testing and verification

Find your tests, run the right tier, orchestrate end-to-end runs, and record the evidence.

`onecrew tests` finds the tests your projects already declare, runs the tier you ask for, and records each run as evidence.

| Command | Does |
| --- | --- |
| `onecrew tests list` | every suite: project, tier, runner, whether the project declared it or onecrew offers its ecosystem's standard command |
| `onecrew tests` | the suites the working changes can affect (the default, `--changed`) |
| `onecrew tests --unit`, `--integration`, `--e2e`, `--all` | one tier, or everything |
| `onecrew tests --only <suite or project>` | just those |
| `onecrew tests select` | which test files the current change reaches, why, and how long they took before; runs nothing |
| `onecrew tests --changed --base <ref>` | what changed since a branch or commit, for CI |
| `onecrew standards check --affected` | the checks and your fast steps for the whole branch, then the tests it reaches; the installed pre-push hook runs it |
| `onecrew tests --no-cache` | run a suite again although it passed on the same files |
| `onecrew tests advise` | the narrowest tier that would prove the current change, and why |
| `onecrew tests history` | the last runs recorded on this machine |
| `onecrew tests report` | suites that take longer than they did, flaky and failing test files, how much was reused, and tests the choice missed |
| `onecrew tests flaky` | test cases that passed and failed on the same code |
| `onecrew tests coverage` | fails when coverage falls below the recorded floor; `--update` accepts a new one |

## What it finds

Declared scripts first: npm, pnpm, yarn and bun `test` scripts (Vitest, Jest, Playwright, Cypress, Mocha, node:test), VS Code tasks, Makefile, justfile and script files. When a project declares no test script, the standard command of its ecosystem: pytest, `go test`, `cargo test`, `dotnet test`, `flutter test`, Gradle and Maven. Watchers and coverage reporters are not test runs and are left out. Nothing is executed while finding.

## Evidence

Each suite records its command, exit code, duration and the counts read from the runner's output (passed, failed, skipped). The summary says how many suites passed, failed, were flaky or were skipped, and **a suite that did not run is skipped, never passed**. If no suite ran, onecrew says nothing was proven, and the command fails when code had changed.

## Changed-only selection, with safeguards

`--changed` runs the test files your change can reach. onecrew follows imports backwards from each changed file in JavaScript, TypeScript (with `tsconfig` paths), Python and Dart, Go by package, an Angular template to its component, and a file that code names by its path. It then limits the command to those files for node:test, Vitest, Jest, `ng test`, pytest, `flutter test` and Go. Another runner runs the whole suite of the changed project.

It is partial and says so, because it can miss an effect through a dependency. So any doubt runs more:

| What changed | What runs |
| --- | --- |
| Shared configuration: a lockfile, `package.json`, `tsconfig`, `pyproject.toml`, CI, `.onecrew/` | every suite |
| A file outside every project that no test reaches, such as a migration in a folder of its own | every suite |
| Test set-up, a deleted or renamed file, a file no test reaches, or a sensitive path | that project's whole suite |
| A claim, a note or a handoff in `.work/` | none |
| Anything that is not a document | also the tests that list the source tree and could read the changed file |
| Anything, after a suite failed or was flaky | also the test files that failed; the whole suite when its output does not name them |
| Anything, while you are on the base branch | every suite, unless the repository works straight on it (`directToBase`) |

Settings, each with `onecrew standards set`:

| Setting | Does |
| --- | --- |
| `tests.escalate` | the sensitive paths, as globs. Built in: folders named `migrations`, `auth`, `authentication`, `authorization` and `permissions`; your list replaces it |
| `tests.untested` | paths no test covers on purpose. A change there is named and does not run everything |
| `tests.steps` | follow at most this many links between files. Faster in a code base where everything leads to everything, and it can miss more |
| `tests.rotate` | how many test files your change does not reach join each `--changed` run in turn. By default 2; 0 for none |
| `tests.jobs` | how many projects run at once. By default half the processors, 4 at most. The one that took longest before starts first |

## In the web app

**Code**, **Tests**, **Repository tests** shows what your change reaches before anything runs, starts it and stops it, and lists the last runs with failing, flaky and slower tests. It runs the same command as the terminal and shows the same history. A [company server](company-server-pages.md) holds no copy of your code, so there **QA** shows the runs of GitHub Actions instead.

## As your tests grow

A run costs what your change reaches, not how many tests you have. Measured on 2026-12-25 on one Windows laptop, in a made repository of 1,100 small test files: choosing them took 3.5 seconds, choosing and running the reached 12 took 5.5 seconds, and a change that reached 600 files took 21 seconds. Your own tests take longer than these small ones; what stays out of a run is what you save.

**Only what changed since the last run.** onecrew remembers each test file with the exact state of the repository it passed on. A chosen file is left out while nothing that reaches it changed since, so a small fix after a long run repeats only the tests it reaches. This works for node:test, Vitest, Jest, `ng test`, pytest and `flutter test`, where the suite can be limited to files.

| What happened | The file |
| --- | --- |
| It failed | runs again, first |
| It failed and passed on the same code | is flaky, and runs until it passes on other code |
| A lockfile, test set-up or a sensitive path changed, or a tool, a package or an environment variable its project names | runs again |
| Its pass is a day old, or the run is `--no-cache`, `--all` or in CI | runs again |
| The run failed without naming the files that failed, or it stops at the first failure | no pass is remembered |

**The choice tests itself.** Each `--changed` run adds two test files your change does not reach, those that waited longest. When one fails, the run says so: the choice missed how your change reaches it, or it was broken before. `onecrew tests report` keeps the list.

**What needs a person.** `onecrew tests report` shows suites that grew slower, flaky files and failing files. It never removes or skips a test, and a file that never failed is not a reason to delete it.

**Agents cannot go round it.** In Claude Code, the installed hook refuses `git commit --no-verify`, `git push --no-verify` and another `core.hooksPath`. It also refuses a whole suite run by hand once that suite is known to take more than a minute and can be limited to files; `onecrew tests --all` is the way to run everything. Codex, Gemini CLI and other agents read the same rule and meet the same git hooks, but no hook stops their commands.

| Limit | What to do |
| --- | --- |
| A test reached only through a name built at run time is not chosen | run everything nightly: the installed CI file does |
| The history is on one computer, and is not shared | read the nightly run in CI for the whole team |
| One suite runs on one machine | when it takes over ten minutes in CI, split it with your runner's own sharding |
| Tests that prove the same thing twice are not found | review; a coverage report per test helps |

## Passes that are reused

A suite, or a step of `onecrew standards check`, that passed is not run again while nothing it can read changed. It is shown as `reused` with the time it passed, and never counted as a new pass. The key is the command, the versions of the tools it starts, what is installed, the environment variables its files name, and the content of the project's files, the files that belong to no project, and every project it names.

It runs again when any of those changed, after a day, and every time once it failed or was flaky on the same files. End-to-end suites, `--all`, `--no-cache` and CI never reuse a pass. `ONECREW_CHECK_CACHE=off` turns reuse off. Passes stay on this computer.

> Note: A check that reads something onecrew cannot see, such as a running database or a file outside the repository, can be reused when that changed. Run it with `--no-cache`.

## What your coding agents are told

`onecrew standards install` adds `.claude/rules/validation-policy.md`, which `AGENTS.md` and `GEMINI.md` name too: the one test after an edit, the reached tests when a task is finished, before a push and in CI, every test only nightly and before a release, and an honest report of what ran, was reused and was skipped.

## In CI

The installed `.github/workflows/onecrew-checks.yml` has one job a project and does not need onecrew. On a pull request and a push to your base branch it runs the projects the change can affect: those with a changed file, and those that name the folder of a changed project. A file outside every project, other than a document, runs all of them. Commands of the repository's root always run. Every project runs nightly, from the file on your default branch, and when you start the workflow by hand. A project that uses another without naming its folder is only caught by the nightly run.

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

Accessibility and visual checks in end-to-end runs, and API contract drift checks.
