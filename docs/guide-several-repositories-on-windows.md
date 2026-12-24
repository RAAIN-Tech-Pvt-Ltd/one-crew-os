# Run agents on several repositories on Windows

Give each agent its own folder and branch, in two repositories at once, from PowerShell, with git alone or with onecrew.

Tested with onecrew 0.1.0 on 2026-12-24, on Windows, with a stand-in for the agent. The commands use no pipes and nothing else that belongs to one shell, so PowerShell takes the same words. If one of
them behaves differently for you, [tell us](https://github.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/issues).

Two agents in one folder change the same files, and neither knows about the other. The answer is a folder and a branch for
each agent.

## What you need on Windows

- **git and Node.js 24.** onecrew runs in PowerShell, without WSL.
- **Claude Code** runs on Windows 10 (1809) and later, in PowerShell or CMD. Git for Windows is optional ([Claude Code setup](https://code.claude.com/docs/en/setup), read 2026-12-23).
- **Codex** runs in PowerShell with a sandbox made for Windows. WSL is for work that needs Linux tools ([Codex on Windows](https://learn.chatgpt.com/docs/windows/windows-sandbox.md), read 2026-12-23).

## Get the example

The example has two folders, `api` and `web`. Here each becomes a repository of its own.

```sh
cp -r onecrew-os/examples/shop shop
cd shop
git init api
git -C api add .
git -C api commit -m "Start"
git init web
git -C web add .
git -C web commit -m "Start"
```

See what is in both of them. This needs no setup and writes nothing.

```sh
onecrew look
```

## Without onecrew

Git can check out one repository in several folders at once. Each extra folder is a worktree with its own branch, and git
refuses to open one branch in two of them ([git worktree](https://git-scm.com/docs/git-worktree), read 2026-12-23).

```sh
git -C api worktree add ../api-discount -b discount
git -C web worktree add ../web-discount -b discount
```

Open one terminal tab for each folder and start an agent in it. Both now work without touching your own folders.

```sh
cd api-discount
claude
cd ../web-discount
claude
cd ..
```

When an agent has committed, look at its branch from the repository, and remove the folder. The branch stays.

```sh
git -C api log --oneline discount
git -C api diff HEAD discount
git -C api worktree remove ../api-discount
git -C web worktree remove ../web-discount
git -C api worktree list
```

Git removes only a clean worktree, so work that was not committed is not lost by accident (same page). Close the agent and
any editor in that folder first.

## With onecrew

Write down one task in each repository.

```sh
cd web
onecrew work add "Show the discount on the page"
cd ../api
onecrew work add "Take a percentage off in total()"
```

Then start an agent for each, two at a time. onecrew makes the worktrees, and gives every agent its task.

```sh
onecrew fleet run --repo . --repo ../web --parallel 2 --agent "claude -p --permission-mode auto"
onecrew fleet status
```

`claude -p` answers once and ends, and `--permission-mode` says what it may do without asking
([Claude Code permission modes](https://code.claude.com/docs/en/permission-modes), read 2026-12-23). Any command that takes its
task from standard input can stand in its place.

Nothing is merged. Each task ends on a branch named after it. Look at it, merge it yourself, and remove the worktrees.

```sh
git diff HEAD onecrew/fleet/W-1
git merge onecrew/fleet/W-1
onecrew fleet clean
```

## What to know

- **Start with two.** Every agent uses your plan's limits at the same time, and you still read every change.
- **A worktree has no installed packages.** Run your install command in it first, or tell the agent to.
- **Ports collide.** Two worktrees of one project want the same port. Give one of them another, as in `$env:PORT = 4101`.
- **On Windows, pause and interrupt of a running agent are not supported.** Stop works.

More about how it works: [Agent runs](agent-runs.md).
