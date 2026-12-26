# Managing rules

List, check, test and add the rules of a repository or a project, with a dry run before anything is written.

```
onecrew governance list --scope web      the rules that apply in the web project, and the file each comes from
onecrew governance validate              every problem, with its file, line and rule, in the settings and the rule documents
onecrew governance test web/.env         which rules protect a path, and which rule documents load for it
onecrew governance add protect "secrets/**" "holds keys" "use the vault" --scope web
onecrew governance fix                   show what would be cleaned up
onecrew governance list --service api    the rules of the folder the api service builds from
```

`add` and `fix` only show what they would change until you add `--apply`.

A project's rules add to the repository's. A project can never remove or turn off one: asking for it is refused, and a project file that tries is reported by `validate`.

## Company rules

A rule for the whole company, or for one department, product or project, is written once, in the **company repository**: the
private one named `<company>-os`, such as `acme-os` ([what it is](set-up-your-company.md#the-idea)). OneCrew OS copies it
into each product's repository it applies to.

| Repository | What it holds |
| --- | --- |
| company, `acme-os` | the rules you write, with people, decisions and the rest of the company's records |
| product, such as `shop` | a copy of the rules that apply to it, and nothing else of the company's |

**Everyone who can open the product's repository can read the copied rules.** If the product is public, so are they. Keep
names, prices and plans out of a rule.

In the company repository:

```
.onecrew/company/rules/company.json              settings rules for every repository
.onecrew/company/rules/department-eng.json       more for the engineering department
.onecrew/company/rules/project-web/frontend.md   a rule document for the web project
```

In the product's repository, with the company repository beside it in a folder named `acme-os`:

```
onecrew governance sync --company ../acme-os     show what would be written here
onecrew governance sync --company ../acme-os --apply
```

Rules only add up from the company down: a narrower scope cannot turn a rule off or replace a wider scope's document, and `sync` refuses rather than guess. The settings go into `.onecrew/company-rules.json` and the documents into `.claude/rules/company-<name>.md`, so an agent started outside onecrew reads them too. Commit them like any other change. If someone edits one of those files, `validate` says so; change the company rule and sync again.

## Instruction files

```
onecrew governance files --scope web     CLAUDE.md, .claude/rules and the pointer files agents read there
onecrew governance instruction add CLAUDE.md "Never push on Fridays"
onecrew governance instruction add .claude/rules/release-days.md "Release on Tuesdays" --apply
onecrew governance instruction remove CLAUDE.md "Never push on Fridays" --apply
```

Rules live in `CLAUDE.md` and `.claude/rules/`. `AGENTS.md`, `GEMINI.md` and the Copilot file only point to them, so they are
never edited here. A line that looks like a secret is refused. Rules that are yours alone, and not the repository's,
belong in [personal rules](workspace-terminal.md) instead.

## Policy packs

Five curated rule packs ship with onecrew and are free: `secrets-hygiene`, `supply-chain`, `agent-safety`, `web-app-security` and `release-readiness`. They are plain JSON rules checked against the files git tracks; they need no account and no network.

```
onecrew policy packs                      the packs, which are on, and how many rules each has
onecrew policy enable secrets-hygiene     turn a pack on for this repository
onecrew policy check [--strict]           exit 1 on any error (warnings too with --strict)
onecrew policy explain no-aws-keys        why a rule exists and how to fix it
onecrew policy waive <pack/rule> "why"    record a reviewed exception
```

Your choices and exceptions are written to `.onecrew/policy/config.json`, which you commit. A waiver stays visible on every check with its reason. A broken config file is an error, never an empty policy. The packs check files and settings; they do not prove that code is safe.

## What it does not do yet

- `sync` reads the company repository from a folder on this computer; it does not fetch it.
- `--service` finds a service's folder from the `build:` of a Compose file; a service with no build folder is refused.
- `validate` checks a rule document's title, enforcement line, `paths:` globs, repeated lines and secrets; whether the checks it names exist is left to `onecrew standards check`.
