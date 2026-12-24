# The toolbox

Prebuilt commands: pause, audit, governance, review, todos, map, standup, and your own.

Utilities every project ends up needing, prebuilt so you do not set them up again. Each one reads real state (files, git, the output of real tools) and prints rows with evidence. **A tool that is not installed, or a check that could not run, is shown as `skip`, never as a pass.** Every one is also installed as a slash command for Claude Code.

| Command | Does | Writes anything? |
| --- | --- | --- |
| `onecrew next` | what to do next and why | no |
| `onecrew resume` | the brief a new session needs | no |
| `onecrew pause` | runs the checks, writes the handoff, lists what is still missing (no summary, no next step, uncommitted files) | the handoff only |
| `onecrew audit` | repository hygiene: license, SECURITY.md, `.gitignore`, committed `.env` files, secrets in tracked files, oversized files, update tool, CI, dependency audits (npm, pip-audit, cargo audit, govulncheck when installed), branch protection (when `gh` can read it), unpushed commits, project checks, governance, work journal integrity | no |
| `onecrew governance` | the governance system itself is intact: files present, a new session receives its brief, agent hooks wired, git hooks active, CI workflow present | no |
| `onecrew review` | a change review: files by area, tests and docs touched, risky areas (migrations, CI, auth, lockfiles, infrastructure), test-integrity flags, checks | no |
| `onecrew todos` | TODO, FIXME and HACK markers by file, flagging ones that say nothing about why, and how long the old ones have waited | no |
| `onecrew insights` | what the files already say, one line per view; [see below](#insights) | no |
| `onecrew map` | languages, folders, manifests, tests and docs at a glance | no |
| `onecrew deps` | outdated dependencies for npm, Cargo and Go (a major version behind is a warning), and whether update pull requests are configured; what it cannot compare is skipped | no |
| `onecrew clean` | what could be cleaned up: ignored build output and caches by size, merged branches, stale worktrees, stashes, with the command for each | no: it deletes nothing |
| `onecrew health` | the repository on one page: the last checks, governance, open and stale work, scheduled jobs and git | no |
| `onecrew standup` | commits, items done, in progress and blocked in the last day | no |
| `onecrew security` | the security rows of review and audit: secrets, `.env` files, dependency audits, protected files, risky areas | no |
| `onecrew plan [id]` | the item to plan and its notes file, where the plan goes before any code | the item's notes file |
| `onecrew decide "<decision>"` | one line in the decision log | the decision log |
| `onecrew commit` | a conventional commit message drafted from the staged diff | no |
| `onecrew pr` | a pull request description from the change record, commits and evidence | no |

`onecrew release draft` is the changelog.

## Insights

Things worth knowing that sit unread in the code and its history. `onecrew insights` gives one line for each view;
`onecrew insights <name>` lists the findings with file and line.

| View | Shows | Warns when |
| --- | --- | --- |
| `leftovers` | merge conflict markers, focused tests (`.only`), breakpoints and dumps, console printing | markers or a focused test (fails); a breakpoint or dump |
| `suppressions` | silenced linter and type warnings: ESLint, TypeScript, Biome, noqa, type: ignore, pylint, nolint, RuboCop, PHPStan, Sonar, Rust allow, SuppressWarnings | one says nothing about why |
| `skipped` | skipped tests in JavaScript, Python, Go, Java and Rust | one says nothing about why |
| `env` | environment variables the code reads, against `.env.example` | one is read and not documented |
| `hotspots` | the large files that change most in the last year, files only one person has changed, and files that change together | never: it informs |
| `size` | source files over 500 lines, identical files, tracked files over 1 MB | a file over 1,000 lines or over 1 MB |

A reason counts when it is written on the same line or on the comment line above. These are text and history
heuristics: a finding is something to read, not a proven defect, and a pattern they do not know is not reported. Of
environment files only the example ones are opened, and only names are printed. Schedule it with
`onecrew schedule add weekly-insights --check insights --at "weekly mon 08:00"`; the job files a work item only when
something fails.

## Your own tools

Add any command to `.onecrew/standards.json`:

```
"tools": [{ "name": "seed", "description": "Seed the dev database", "command": "node scripts/seed.mjs" }]
```

Run it with `onecrew tool seed`; `onecrew tool` lists yours beside the built-ins. This is how the toolbox stays independent of any language or stack.

## Audit is evidence, not a score

`audit` does not invent a grade. Each row says what was read or run. The summary counts passes, warnings, failures and skips separately, and says that skips did not run. Rows draw on common repository-health practice (for example the OpenSSF Scorecard's checks) and on the dependency audit tools of each ecosystem.
