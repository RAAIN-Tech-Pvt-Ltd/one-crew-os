# Existing setups and reinstalling

What onecrew does when your repository already has rules, docs, hooks or a previous onecrew install.

Many repositories already have some of what onecrew can generate: rules for coding agents, a docs folder, change records, hooks, a pre-commit setup, a `.todo/` folder. Running setup again on a repository onecrew has already set up is the same situation. onecrew **detects first, shows you, and asks per part**.

## What detection shows

For each part of the [standards kit](standards-kit.md) it lists every file the kit would create and marks it:

| Mark | Meaning |
| --- | --- |
| exists | that exact file is already there |
| covered | a different file you have already does the same job (for example your `security-and-runtime.md` covers the kit's `security-and-secrets.md`) |
| missing | nothing covers it |

It also lists other systems it recognizes and will not touch: agent work tracking, a governance toolchain, your own hook scripts, secret-scanner configuration, existing CI workflows.

## The five choices, per part

| Choice | What happens |
| --- | --- |
| **Generate** | Writes the kit's files that are missing. Leaves every existing file alone |
| **Keep what exists** | Writes nothing. Records your files so `onecrew standards status` can track them |
| **Fix gaps only** | Writes only what is missing **and** not already covered by an equivalent file you have |
| **Replace** | Overwrites with the kit's version, after saving your file under `.onecrew/backup/<timestamp>/` |
| **Skip** | Leaves this part out entirely |

Setup recommends one for each part: nothing exists, generate; everything exists, keep; partly there, fix gaps.

## Guarantees

- onecrew **never overwrites a file it did not write**, and never one you edited since it wrote it. Those are reported as "kept as yours".
- Existing hooks in `.claude/settings.json` are kept. onecrew adds its own beside them and only ever replaces entries it added earlier.
- If the pre-commit framework, husky, or a custom `core.hooksPath` manages your git hooks, onecrew writes its hooks to `.githooks/` but does **not** activate them. It tells you the one line to call from your tool instead.
- Your `.todo/` folder is safe: onecrew writes `queue.json`, `journal.jsonl`, `next.md`, `handoff.md`, `items/` and a `.gitattributes`, and never your `README.md` or other files there. If you would rather keep it separate, choose another folder in setup.

## Reinstalling over an earlier onecrew install

`onecrew standards status` compares each file with what onecrew wrote:

| State | Meaning |
| --- | --- |
| ok | unchanged since onecrew wrote it |
| modified | you changed it; kept as yours |
| missing | removed |
| outdated | unchanged, and the kit now has a newer version |

`onecrew standards update` rewrites **only unchanged files** to the newer version. Modified files are listed, never touched.

## Your workspace settings

If onecrew already has settings for this workspace, setup says so and offers to keep them (every step then starts from your current values), start fresh (the old settings are saved aside), or cancel.
