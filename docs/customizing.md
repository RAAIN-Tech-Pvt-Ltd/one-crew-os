# Customizing

Every setting, where it lives, and how to change it during or after setup.

Nothing in onecrew is locked. Settings live in two places, and generated files are plain files you can edit.

## Workspace settings (private to your machine)

Set with `onecrew config set <key> <value>`, listed with `onecrew config list`.

| Key | Meaning |
| --- | --- |
| `defaultProjects` | what `start`, `restart`, `rebuild` act on with no name |
| `autoStart` | projects started when the console opens and by `onecrew up` |
| `autoStartOnOpen` | `false` to start them only with `onecrew up` |
| `startOptions.<project>` | options passed whenever it is auto-started, e.g. a device or flavor |
| `checkCommand` | what `check` runs |
| `autoDash` | open the deck after starting projects |
| `graceMs` | how long to wait before force-stopping |
| `staleDays` | days after which a business document counts as stale |
| `reloadKeys.<project>` | the keys for hot reload and hot restart |
| `projectPrefix` | the prefix removed from project names |
| `agent` | which account agents will use: `cli`, `apikey` or `later` (never a key) |

## Standards settings (shared with your team)

In `.onecrew/standards.json` in your repository, with no secrets in it. Change one with `onecrew standards set <key> <value>` (for example `onecrew standards set steps auto`, `onecrew standards set steps.fast lint="npm run lint"`, `onecrew standards set directToBase true`) or edit the file:

| Key | Meaning |
| --- | --- |
| `preset`, `packs` | which parts of the kit are installed |
| `forbidAgentSignatures` | refuse agent attribution in commits, pull requests and files |
| `approvalGate` | agents propose and wait for approval before editing |
| `commitOnlyWhenAsked` | agents commit and push only when asked |
| `directToBase` | allow commits and pushes straight to the base branch (some solo repositories of documents want this) |
| `protectedPaths` | globs agents may not edit, each with why and what to do instead |
| `docsImpact`, `docsImpactRules` | code areas that must change together with a doc |
| `steps` | your own `fast`, `full` and `pr` commands: format, lint, types, tests |
| `boundaryTerms` | words that mark business content that does not belong in the code repository |
| `forbiddenCommitLines` | patterns refused in commit messages |
| `workDir`, `work` | where the work map lives, where items come from |
| `tools` | your own commands, listed with the built-ins |
| `tests.retries`, `tests.timeoutMinutes` | retries for `onecrew tests` (a pass after a retry is reported as flaky) and a time limit per suite |
| `tests.e2e.needs`, `tests.e2e.url`, `tests.e2e.timeoutSec` | the services end-to-end suites need, and the URL that says they are up |
| `onecrewCommand` | the command hooks call, if `onecrew` is not on PATH |
| `rulesBudgetBytes` | how much always-loaded rule text is allowed |

## Monorepos and project settings

The repository's `.onecrew/standards.json` is the root, whichever folder you run from. A project folder may add its own
`.onecrew/standards.json` holding only what differs:

```
{
  "style": "concise",
  "protectedPaths": [{ "glob": "migrations/**", "why": "an applied migration", "instead": "Add a new one." }],
  "steps": { "fast": [{ "id": "lint", "command": "npm run lint" }] }
}
```

| In a project's file | How it combines |
| --- | --- |
| `protectedPaths` (globs relative to the project), `forbiddenCommitLines`, `boundaryTerms`, `forbidAgentSignatures` | adds to the repository's. A project can never remove a repository rule |
| `steps` | run in the project's folder when its files change, named `apps/web:lint` |
| `style` | the closest folder wins; see [response styles](response-styles.md) |
| everything else (hooks, work map, schedule, base branch) | belongs to the repository, and is ignored here |

`onecrew standards layers` shows what applies where you are. A project file that is not valid JSON is an error: rules
never stop applying quietly. Commit these files, so the team and CI get them.

## Edit the generated files

Rules, docs, templates, skills and hooks are ordinary files. Edit them. onecrew records what it wrote and never overwrites a file you changed; see [Existing setups](existing-setups.md).

## Change your mind later

`onecrew setup` again, `onecrew standards install` to add a part, `onecrew standards remove <part>` to remove one (only files you have not edited are deleted), `onecrew init --business-name <name>` to rename a companion.

## Documents whose links are checked elsewhere

The link check follows relative links from where a file sits. Documents that are built by a site generator, or copied
somewhere else before anyone reads them, can be left out with globs in `.onecrew/standards.json`:

```
"linkCheckSkip": ["apps/onecrew-website/content/**"]
```

Use it only where another check covers those links.
