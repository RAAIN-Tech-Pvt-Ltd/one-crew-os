# The workspace terminal

One prompt for the whole workspace: projects, coding agents, monitoring, work and git.

Type `onecrew` in your project folder, or finish the [installer](installation.md). One prompt then drives everything;
`help` lists the everyday commands and `help advanced` every other one, Tab completes, and leaving never stops what is running.

## Projects

| Command | Does |
| --- | --- |
| `start`, `stop`, `restart` | run your projects |
| `deck` | every process live on one screen; Esc returns |
| `logs <name> [lines] [text]` | read or search output |
| `scripts`, `run` | anything a project declares |

## Coding agents

Agents run through each vendor's own command line tool, on your account. onecrew stores no key.

| Command | Does |
| --- | --- |
| `agent` | which of Claude Code, Gemini CLI and Codex are installed |
| `agent start claude web` | open that agent in the `web` project; quit it to come back |
| `workflow`, `workflow start <id> "<goal>"` | ready-made ways of working, with your approvals; see [workflows](workflows.md) |
| `agent review` | another agent reads your changes, without editing them; see [a second opinion](agent-tools.md#a-second-opinion) |
| `style`, `style concise` | how agents answer you: concise, balanced (default), explain or learn; see [response styles](response-styles.md) |
| `dispatch "<task>"` | run one task without a conversation, with usage recorded |
| `account`, `capacity`, `route`, `queue` | several accounts, limits and routing: see [accounts and usage](agent-accounts-and-usage.md) |

Any other agent works too, with its own screen: see [using any coding agent](agent-tools.md).

## The screen

`deck` (or `onecrew` with no command) opens the screen on the Inbox. Its bar shows every tab at all times, in four groups: `Inbox │ Roles · Quality │ Projects · Agents · Work map · Git │ Settings · Help`. Opening one never hides another. On a narrow terminal names shorten, and what still does not fit waits behind a `›`. Screens with parts open on an Overview, with the parts as sub-tabs beside it.

| Area | Screen | Opens on | Sub-tabs |
| --- | --- | --- | --- |
| Inbox | Inbox | what the roles found for you, most severe first, then sessions waiting for an answer, failures, the next work, what to try | none |
| Roles | Roles | the roles and the Inbox history | Roles, History |
| Roles | Quality | the verdict, and one line per part | Checks, Audit, Governance, Findings |
| Work | Projects | every project, its state and fixes | one per project that ran |
| Work | Agents | usage, cost, limits, reliability and approvals of every account | Context, History, then one per account |
| Work | Work map | the work in order | Handoff, All items, Jobs, Runs |
| Work | Git | branch, changed files (click one for its diff), last commit, open pull requests with failing checks and what is new | Changes, History, Branches, Pull requests, Review |
| Settings | Settings | the workspace settings and your accounts | Workspace, Accounts |
| Settings | Help | every command, grouped by screen, each with one worked example | none |

Open a tab by clicking it or with `tab <name>`, such as `tab git`; Alt+1 to Alt+4 open the first tab of each group. A sub-tab opens by click or by typing its command on its screen, such as `git log 30` on Git. Checks, audit and review take a while, so they run only when asked. Tabs only show; the actions are typed commands, the same code the command line uses, so a push or a pull request still asks first and a protected branch is still refused. A folder that is not a repository has no Git screen. Ctrl+L draws the screen again.

The box at the bottom is the same on every tab, and its title says what Enter does there: `command`, or `ask <account>` on an account's tab. `ask <text>` works from any tab: it goes to your default account and opens its tab. `history` lists every chat with any account, newest first; type to find one by its title or first request, and press Enter to carry it on.

The line under the box says what to type next there: `setup` when there are no projects yet, `start <project>` when nothing runs, the fix when a project stopped with an error, and how to go back. An error says what happened, why, and the command to try next.

## One context for every agent

Every coding agent session, on any provider or account, is told the same shared context of the repository: the work, the last handoff, recent decisions, notes, every session and the uncommitted changes. Later requests carry only what changed. `continue <session>` carries on any session in the account you are in, with its conversation, and `note <text>` tells every agent something. The Agents tab's Context sub-tab shows it all.

A note is information. A rule of your own, such as "do not push today", is an instruction: `onecrew rules add "<text>"`
keeps it outside every repository, aimed at all sessions or at chosen agents, accounts, repositories or sessions, with
an optional end (`--until 2026-12-20`, `--for 3d`). Sessions started in OneCrew are told their rules ahead of the
shared context, and `onecrew rules show` prints exactly what a session receives. `onecrew agent start` does not pass
them yet.

## In the browser

`ui open` starts the web version if it is not running and opens it in your browser; the **open web** link in the top bar does the same. It is the same screen, on this computer only. It stays up until `ui stop` or `down`; with no page open for ten minutes the screen behind it ends, and opening the page starts it again.

## Monitoring

| Command | Does |
| --- | --- |
| `deck` | state, output and `[up]`/`[down]` for each link |
| `usage report` | tokens by provider, model and project |
| `monitor` | the usage dashboard with charts, in your browser, as a background job |
| `monitor otel` | receive Claude Code telemetry |
| `monitor stop` | stop those jobs |

> Note: Monitoring covers your processes, their output and links, and agent usage. It does **not** measure CPU, memory
> or request traffic, and it is not a production monitoring service.

## Work, code and business

`next` and `work` for what to do, `git` and `pr` for code, `tests` for proof, `biz` and `assets` for the company
around the product.
