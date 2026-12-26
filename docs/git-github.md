# Git and GitHub

Status, stage, commit, pull, push, branches, conflicts, pull requests, reviews, checks and issues, without a separate git client or the browser.

The daily loop from branch to merged pull request, without a separate git client. onecrew drives the `git` CLI you already have and GitHub through your own `gh` login; it is not a second implementation of git.

> Note: The git commands are covered by automated tests against real repositories and a local remote. The GitHub commands were tested against a stand-in for `gh`, not against GitHub itself.

## Commands

| Area | Commands |
| --- | --- |
| Status | `onecrew git status`: branch, upstream, ahead and behind, staged, unstaged, untracked, conflicted, and any merge or rebase in progress |
| Staging | `onecrew git stage <files>` (or `.`), `onecrew git unstage [files]` (your edits are kept) |
| Commits | `onecrew commit` drafts a conventional message from the staged diff; `onecrew git commit -m "<message>" [--all] [--amend]` runs the checks first |
| Branches | `onecrew git branch` lists them (merged ones marked), `branch new <name> [--from base]`, `branch delete <name>` (merged only), `branch compare [branch] [--with b]` (commits ahead and behind, and the files that differ), `branch merged` and `branch unmerged`, `onecrew git switch <name> [--stash]` |
| Sync | `onecrew git fetch`, `onecrew git pull [--rebase]` (fast-forward by default), `onecrew git push [--force-with-lease]` |
| Conflicts | `onecrew git conflicts`, `onecrew git conflict <file>` shows each hunk (ours, base, theirs), `onecrew git resolve <file> ours\|theirs\|both [--hunk n]`, then `onecrew git continue` or `onecrew git abort --yes` |
| History | `onecrew git log [n]`, `onecrew git show [ref]`, `onecrew git stash [list\|push\|pop\|apply\|drop]`, `onecrew git tags`, `onecrew git tag <name>` |
| Pull requests | `onecrew pr` drafts the description; `pr create` (a draft by default), `pr list [--mine\|--review\|--drafts]`, `pr view`, `pr comment [n] -m <text>`, `pr review [n] --approve\|--changes -m <why>\|--comment -m <text>`, `pr ready`, `pr merge [--squash\|--merge\|--rebase]`, `pr close` |
| Checks | `onecrew pr checks [n]` lists them, `--watch` waits until they finish, `--failed` shows each failed workflow run with the last lines of its failing steps' log, `pr rerun <run>` runs its failed jobs again |
| What changed | `onecrew pr updates` lists what is new on your open pull requests since you last ran it: a review, a check that failed, all checks passing, new comments, and pull requests that started or stopped waiting for your review. `--peek` shows it without marking it seen. It reads only when you run it; nothing runs in the background |
| Issues | `onecrew issue list [--assigned\|--mentions]`, `issue view <n>` (with its last ten comments), `issue create`, `issue comment <n> -m <text>`, `issue close <n> [--reason done\|not-planned]`, `issue reopen <n>`, `issue label <n> <label> [--remove]`, `issue assign <n> <login\|@me> [--remove]` |
| Releases | `onecrew release draft` (notes from change records and commits since the last tag), `release create <tag>` (a draft release) |

**In the browser:** **Code > Changes** in the web app shows the same status and history. **New branch** starts one with your
changes, **Include** and **Leave out** choose what goes in, and **Commit**, **Pull** and **Push** run the same checks.

## Safety rules, built in

- **Nothing destructive without an explicit flag.** There is no `reset --hard` and no `clean`. Dropping a stash or aborting a merge needs `--yes`.
- **No plain force-push.** Only `--force-with-lease`, only when you ask for it by name, and never to the base branch.
- **Pull never runs on a dirty tree or in the middle of a merge or rebase.**
- **No commits or pushes straight to the base branch** unless the repository allows it (`directToBase` in `.onecrew/standards.json`) or you pass `--to-base`.
- **Commit and push run the checks first** (the fast tier for a commit, the pull-request tier for a push) when the standards kit is installed. A failing check stops it.
- **Amend only on request, and never a commit that is already pushed.**
- A commit message, pull request, issue or release text that carries a secret, or an agent signature your policy forbids, is refused.
- **Every write to GitHub needs confirmation** (`--yes`, or a yes at the prompt): creating, marking ready, merging, closing, comments, reviews, labels, assignees, reopening, running failed jobs again, issues and releases. A no sends nothing. Merging is refused while the pull request's checks fail.
- **Labels are never created.** `issue label` adds only a label the repository already has, with its own spelling; a name it lacks is refused, because labels are set up by people.
- Comments and reviews are checked like a pull request's text: a secret or a forbidden agent signature stops them, and asking for changes needs the reason. Reviews are one summary; notes on single lines stay in the browser for now.
- Issue text and comments shown by `onecrew issue view`, and the log lines shown by `pr checks --failed`, are marked as untrusted, and onecrew never stores them. A log line that looks like a secret is left out.

## How a pull request description is drafted

From the change record the branch added in `.changes/` (when the repository keeps them), else from the commits. onecrew adds the evidence it measured (the last check run, the diff size, the areas touched) and a **Not verified** section to fill in. Review the draft before creating it.

## Providers

GitHub through your own `gh` login (install it from cli.github.com and run `gh auth login`). Other hosts (GitLab, Bitbucket) come later.

## What it will not replace

A code editor. onecrew handles everything around editing; the editing itself is yours, or a coding agent's that you open with `onecrew agent start`. See [Architecture](architecture.md).

## What a run changed

Before an agent or a script starts work, `onecrew changes start` remembers where it began: the commit, and every file you had already changed. Afterwards `onecrew changes show` lists what changed since, per file: added, modified, renamed or deleted, with the lines added and removed, and the task and reason you gave.

```
onecrew changes start --scope src/ --task T-9 --reason "speed up the parser"
onecrew changes show
onecrew changes save record.json
```

- Your own uncommitted changes are not counted as the run's. If the run changed one of those files further, the line is marked `ON TOP OF YOUR CHANGES`. If your uncommitted work disappeared from a file, that is named too.
- `--scope` lists the paths the work is expected to touch (a folder ending in `/`, a name, or `*` and `**` patterns). A change outside it is marked `OUTSIDE SCOPE` and listed.
- A commit made during the run still counts, because the comparison is against the starting commit.
- `save` writes the files, counts and a patch. Applying that patch to a checkout of the starting commit reproduces the run's files; a test does exactly that, including a rename, a deletion and a binary file.

Your staging area is never changed: git compares a temporary copy of it. Not done yet: the same list in the local web and the console, and a link from an agent session to its change record.

## Not done yet

The project board is read by `onecrew board reconcile`, and `onecrew board apply` makes the moves it reports; `onecrew board move <issue> <status>` moves one issue by hand. `onecrew board map` changes which status each state moves to, choosing only statuses the project already has, `onecrew board overview` lists open issues by status with the moves still missing, and `onecrew board doctor` says what would make a board command refuse (no project scope on the gh login, a status the project lacks, one of GitHub's own status workflows left on); the deck's Git tab shows it as its Board view. Each writing command shows what it would do and writes only with `--yes`. In a repository with the `board-events` workflow, GitHub runs `board apply` itself on each pull request, review, finished check run and closed issue. In the deck, the Git tab's Pull requests view puts it together: what changed since you last looked, each open pull request with its checks and review, and the issues assigned to you, each with its actions. A read runs at once; a write fills the command line and asks before it sends. The overview counts failing checks and what is new. The local web's Git page shows the same: what changed since you last looked (with Mark seen), each open pull request with its checks and review, and your issues. Its Comment, Approve, Ask for changes and Close as done buttons each ask in the browser before they send, and send what the terminal would.
