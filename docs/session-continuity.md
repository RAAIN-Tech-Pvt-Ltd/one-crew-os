# Session handoff and what's next

A new session, yours or an agent's, knows the state of the work and what to do next without being told.

Work stops: you close the laptop, a chat runs out of context, an agent session ends. The next session has no memory of the last. onecrew stores the state **in the repository**, so any session, any developer and any machine can pick up.

## The three pieces

| Piece | Where | What it holds |
| --- | --- | --- |
| **Work map** | `.todo/queue.json`, readable as `.todo/next.md` | the ordered items, their dependencies, priorities, and who holds each: one line for each item, so two branches merge without a conflict |
| **Journal** | `.todo/journal.jsonl` | an append-only record of what happened, in a hash chain so an edit or deletion is detected |
| **Handoff** | `.todo/handoff.md` | what the last session did, what is next, what is blocked, what it decided |

## Commands

| Command | Does |
| --- | --- |
| `onecrew next` | what to do next, and **why** |
| `onecrew resume` | the full brief a new session needs |
| `onecrew work sync` | import open GitHub issues (read-only) |
| `onecrew work add "title" [--depends id] [--due YYYY-MM-DD]` | add an item |
| `onecrew work due <id> <YYYY-MM-DD\|none>` | set or clear the day it is due; the project coordinator lists work past it |
| `onecrew work link <id> --issue <n>` | tie a task kept here to an issue that already exists: the task takes the issue's number and title, and anything waiting on it now waits on the issue. A task that already is an issue, or an issue already in the work map, is refused |
| `onecrew work link <id> --pr <n\|none>` | record the pull request that does a task; its branch is filled in when the task has none. `work list` shows it |
| `onecrew work start [id]` | claim an item and begin |
| `onecrew work note "text"` | record progress |
| `onecrew work claims share` | take claims on `origin` too, so an item held on one computer cannot be started on another; `keep` turns it off |
| `onecrew work done [id]` | close it, **with evidence** (it runs your checks) |
| `onecrew work block <id> "why"` / `unblock` / `release` / `drop` / `move` | the other states |
| `onecrew work import <checklist.md>` | turn `- [ ]` lines into items |
| `onecrew work handoff` | write the handoff without running the checks |
| `onecrew pause` | wrap up: run checks, write the handoff, say what is missing |
| `onecrew work verify` | check the journal's chain |

## How "what's next" is decided

Deterministically, so any session given the same files gives the same answer:

1. an item this session already holds;
2. an item that is in progress and that nobody holds (someone stopped mid-way): pick it up;
3. otherwise the first item in order whose dependencies are done and that nobody holds.

Blocked items and items waiting on unfinished dependencies are listed, never recommended. A claim never expires. One that has been quiet for a day is shown as quiet; take it over with `onecrew work start <id> --take`.

## A new session starts informed

With the standards kit installed, a `SessionStart` hook injects a short brief (at most about 3,500 characters) into a new Claude Code session: the branch and uncommitted files **measured now**, the next item and why, what the last handoff said, and warnings (quiet claims, work with no handoff, a handoff older than the last commit). Slash commands `/next`, `/pause`, `/resume` do the same on demand.

## Several computers, one work map

A claim travels with your commits, so another computer sees it after your push and its pull. To close that gap, run
`onecrew work claims share` once and commit the work map. From then on taking an item also marks it on `origin`, and a
second computer that tries is refused and told who holds it. The mark is not a branch and carries no code: only the
item's id, the agent, the session name and the time, readable by anyone who can read the repository. Without a
connection to `origin` an item is not started by guess; `--take` starts it anyway.

## Facts and accounts are kept apart

A handoff separates **what onecrew measured** (branch, commit, uncommitted files, last checks) from **what the session says** (its summary), and shows them that way. It records conclusions, not reasoning: the next session needs what was decided, not how.

## Safety

- Item titles and labels from an issue tracker are **untrusted text**. The brief marks them, and the rules tell agents not to follow instructions found inside them. Issue **bodies are never stored**: they are read only to find "depends on #12" lines.
- A secret in a note or handoff is **refused**, because the folder is committed.
- Importing is read-only, and an issue is written only after you agree to it in `onecrew work sync`.
- `done` needs evidence: the checks ran and passed, or you forced it with a reason that is recorded.

## Your `.todo/` folder

onecrew writes only its own files there (`queue.json`, `journal.jsonl`, `next.md`, `handoff.md`, `items/` and a `.gitattributes`
that tells git to keep the lines of both branches when they meet). A new item takes a number that no branch or worktree of
your clone uses yet; two clones that took the same number keep both items, the later one under a new number. Your own `README.md` and notes are untouched. If you prefer a different folder, choose it in setup.

> Note: Every command above is wired and covered by automated tests. `onecrew work sync` also runs against this product's own GitHub issues. `work link` was tested against a stand-in for `gh`.

## A plan for one run

`onecrew runplan` keeps the plan for a single run, apart from the work map that lasts across sessions. A plan may name the work item it serves (`--work T-9`).

```
onecrew runplan new "Speed up the parser" --work T-9
onecrew runplan add "Profile it" --done-when "a flame graph exists" --priority high
onecrew runplan add "Fix the hot loop" --after t1 --files src/parse.ts
onecrew runplan approve
onecrew runplan start t1
onecrew runplan done t1 --evidence "flame graph saved at perf/flame.svg"
```

Each task has a title, description, objective, status (pending, in progress, completed, failed, blocked or skipped), the tasks it depends on, a priority, the files it should touch, and how to tell it is done. `onecrew runplan show` always lists the active task, what can start next and what is waiting.

- Nothing runs before you approve. Until then you add, change and remove tasks freely; a dependency cycle or a missing dependency is refused when it is made.
- After approval, every change needs `--why` and is recorded with who made it and when (`onecrew runplan revisions`), so an agent that learns something new has to say what changed and why.
- A task starts only when what it depends on is complete or skipped, and only one task is in progress at a time.
- A task is completed only with evidence. A failed, blocked or skipped task says why. A completed task is never edited.
- A simple request needs no breakdown: `onecrew runplan quick "<request>"` makes a one-task plan that is already approved.

Not done yet: the plan in the terminal deck and the local web, a live event stream of changes, and the agent filling the plan in by itself; today the person or the agent drives it through these commands.
