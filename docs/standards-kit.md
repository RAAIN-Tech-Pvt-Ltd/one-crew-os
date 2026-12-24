# Standards kit

Rules, docs, change records, hooks and checks for any repository, generated once and yours to change.

Mature projects accumulate governance: rules for how agents and people work, hooks that enforce them, one check command that editors, git and CI all run, a documentation system, a record of every change. Writing that by hand takes months. The kit generates a sound version for **any language and any repository** in a minute, and every file is yours afterwards.

## The parts

| Part | You get | Presets |
| --- | --- | --- |
| **Working rules** | engineering contract (what is fixed, what you can override, precedence, "questions are answered, not acted on"), communication, security and secrets, git workflow, writing style, code quality, optional no-agent-signatures; and the map each agent reads first: `CLAUDE.md` (Claude Code), `GEMINI.md` (Gemini CLI, which imports every rule with `@` lines) and `AGENTS.md` (OpenAI Codex, which lists them). All three point at the same rules in `.claude/rules/`; keep only some with `"agents": ["claude"]` in `.onecrew/standards.json` | all |
| **Session continuity** | the rule, two skills (start, handoff) and the commands `/next`, `/pause`, `/handoff`, `/resume`; see [Session handoff](session-continuity.md) | all |
| **Docs system** | `.docs/` index, documentation contract, a table of every rule and what enforces it, a decision log, ADRs with an index and template, a feature-doc template | standard, strict |
| **Change records** | `.changes/`: one short record per task (problem, options, what changed, what was **not** verified), reusable as the pull request description | standard, strict |
| **Agent skills and commands** | change gates, change recording, testing, docs, review, production readiness; `/check`, `/review`, `/audit`, `/pr` and more; explorer, implementer and architect roles | standard, strict |
| **Agent hooks** | for Claude Code (Gemini CLI and Codex get the same checks from the git hooks and CI): block edits to protected files, check each edit, refuse a failing commit or push, check the work before a turn ends | all |
| **Git hooks** | pre-commit, commit-message and pre-push hooks running the same checks for people | strict |
| **CI workflow** | a GitHub Actions workflow running your configured checks on every pull request | strict |
| **Code and business boundary** | a rule and a check keeping pricing, market analysis and roadmaps out of the code repository | strict |

Presets: **minimal** (rules and safety hooks), **standard** (recommended), **strict** (everything).

## One command, run everywhere

Hooks, git hooks and CI all run `onecrew standards check`, so there is no second implementation to disagree with the first. Tiers: `fast` (the changed files), `full` (everything, plus your tests), `pr` (what a pull request runs), `message` (a commit message only).

Built-in checks: rule files within their size budget and naming enforcers that exist, links in docs resolve, plain headings, ADRs indexed with a status, protected files not edited, high-confidence secret patterns, agent signatures in commit messages (when you forbid them), documentation updated with mapped code (or a `Docs-Impact:` line saying why not), business content kept out of the code repository, **plus your own format, lint, type and test commands**.

> Note: **A check that did not run is reported as skipped, never as passed.** The summary always shows the skipped count.

## Hooks fail open and can be skipped

A hook that blocks all work when it breaks gets disabled, and a disabled hook enforces nothing. So every hook allows the action when it fails internally, says so, and honors `ONECREW_SKIP_LOCAL_CHECKS=1` for the slow ones. CI still runs the checks.

## It is yours

Every generated file is a plain file in your repository. onecrew records a hash of what it wrote, so:

- edit any file freely; onecrew will never overwrite it;
- `onecrew standards status` shows each file as ok, modified, missing or outdated;
- `onecrew standards update` refreshes only files you have not touched;
- `onecrew governance` checks that the system itself is intact: hooks still wired, files not silently deleted.

Customize protected paths, the documentation-impact map, your check steps, forbidden commit lines and business terms in `.onecrew/standards.json`. See [Customizing](customizing.md) and [Existing setups](existing-setups.md).

## Derived from real practice

The kit generalizes the governance of a production monorepo (rules split into fixed invariants and overridable defaults, enforcement by hooks that call the same command as CI, change records reused as pull request text, documentation that must change with the code). Nothing specific to that project is in the kit; a conformance test fails the build if a project name appears in the engine.

## Lockfiles

A changed lockfile is refused, because a hand edit is overwritten by the next install. `package-lock.json`,
`pnpm-lock.yaml` and `yarn.lock` pass when the `package.json` beside them changed in the same change, which is what the
package manager does.

## Verification state

`onecrew verification record` runs the checks and keeps the result; `onecrew verification` shows the latest state and `onecrew verification history` lists every run, oldest first. The state is one of five words, taken only from the check report:

| State | Meaning |
| --- | --- |
| VERIFIED | every check ran and passed |
| PARTIALLY VERIFIED | some passed and some were skipped on purpose; the skips are listed with their reason |
| UNVERIFIED | nothing passed: no run was recorded, or every check was skipped |
| FAILED | at least one check failed; its output is kept (credentials removed) |
| BLOCKED | a check could not run because something is missing, such as an uninstalled tool; the reason is shown |

A skipped check is never counted as passed, and a failure outweighs everything else. A result is marked out of date as soon as the files change after the run, so a green result is never carried over to different code. Earlier runs stay in the history, so the path from failed to verified is visible. Passing says only that the listed checks passed; it does not show that every feature works. Not done yet: the same view in the local web and the console, and one record per agent session (use `--session` to label runs yourself).
