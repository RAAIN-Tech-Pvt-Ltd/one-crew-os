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

`deck` (or `onecrew` with no command) opens the screen on the Inbox. The menu at the left holds seven places. They are the same places, with the same names and order, as in the web app, and they never move.

| Place | What is there | Parts |
| --- | --- | --- |
| Inbox | what waits for you: findings, questions from agents, failures, the next work | none |
| Agents | your conversations with coding agents, their usage and limits | Sessions, Context, History, then one per account |
| Work | what to do next, and what runs by itself | Tasks, Scheduled jobs, Runs |
| Projects | your apps and services: start, stop, output, fixes | one per project that ran |
| Code | from a change to a release | Changes, Pull requests, Tests, Checks, Releases |
| Company | the people, the decisions and the assistants | People, Decisions, Assistants, Reports, Spending, Posts |
| Settings | connections, models and how this workspace behaves | General, Connections, Models, Server, Setup |

| To | Press |
| --- | --- |
| find anything: a place, a session, a project, a task or a command | Ctrl+K, type, Enter |
| open a place | Alt+1 to Alt+7, or click it |
| step through its parts | Alt+Left, Alt+Right, or click one |
| go back to the Inbox | Esc |
| draw the screen again | Ctrl+L |
| see every place and key | `?` on an empty line |

The row at the top names your folder, the branch and **where you are**, as a coloured badge: `Local`, `Local · connected to` your company server, or `Server`. On a terminal narrower than 100 columns the menu is one row above the page.

Checks, audit and review take a while, so they run only when asked. Every action is a typed command, the same code the command line uses, so a push or a pull request still asks first and a protected branch is still refused.

The box at the bottom is the same everywhere, and its title says what Enter does there: `command`, or `ask <account>` in a conversation, where everything typed goes to the agent. `ask <text>` works from anywhere: it goes to your default account and opens it. `history` lists every chat with any account, newest first; type to find one by its title or first request, and press Enter to carry it on.

The line under the box says what to type next there: `setup` when there are no projects yet, `start <project>` when nothing runs, the fix when a project stopped with an error, and how to go back. An error says what happened, why, and the command to try next.

## Working with a list

Projects, Tasks, Scheduled jobs, Changes, Pull requests, People, Decisions, Assistants, Spending and Settings share one layout. The list is at the
left, with what needs you first. The chosen one is at the right: a project's latest output, a file's change, a
person's position and department. Below 84 columns it stands under the list.

| To | Press |
| --- | --- |
| choose one | Up, Down, or click it |
| do the first thing the last row names, such as open or start | Enter, or click it again |
| do another of them | Alt and its letter, such as Alt+R to restart, or click it |
| show only what matches | `/` and a few letters; Esc shows all |
| scroll the chosen one | PageUp, PageDown, or the wheel over it |

What only reads or is easily undone runs at once. Anything else, such as stopping a project, committing or approving,
is put in the box for you to read, and Enter sends it. An empty list says what the place is for, and Enter does the one
thing that fills it.

## Clocking in and out

Where your company is set up, press F9 or click the clock at the top to start or end your working day. When this computer
is signed in to your company's server, nobody asks for your id. Offline, the time is kept here and sent later. Home and the
Inbox show your day and the commands you use most.

## Working with an agent

The list at the left shows who needs you first, then what is working, then the recent sessions of all your accounts.
Conversations held outside OneCrew are folded at the end.

| To | Press or type |
| --- | --- |
| move between sessions | Alt+Up, Alt+Down, or click one |
| start a session, and choose its account | Alt+N, or click **+ New session** |
| carry a session on with another account | `/switch <account>`, or Alt+I and click the account |
| delete a session | click **×** on its row, then **yes** |
| write a new line | Alt+Enter, or end the line with `\` |
| send the next message while it answers | write it and press Enter; it goes when the reply ends |
| stop the reply | Esc |
| let it edit files, or not | Shift+Tab |
| see the changed files, tests, run and account | Alt+I; click a file for its diff |
| show or hide the list; the choice is kept | Alt+S, or click **☰** at the left of the accounts |
| open the steps of a reply | click the line, or Alt+T for all |
| copy text | drag over it; it stays in the part of the screen you began in. A double click takes a word, a triple click the whole line |
| copy a long part | keep dragging past the top or bottom, and it scrolls |
| copy the agent's last reply | `/copy` |
| run a command of the agent, or of OneCrew | `/` and its name, or Ctrl+K |
| run OneCrew's command where the agent has the same name | `//status` |
| run a shell command | `!npm test` |

Each step shows how it went: yellow is running, green is done, red failed, with a few lines of what came back. The agent's own
task list is shown once, as it stands now.

When an agent asks to do something, a card appears above the box:

| Key | Answer |
| --- | --- |
| Y | allow it once |
| A | allow this tool for the rest of the session; not offered for a high risk |
| N | refuse |
| M | refuse, and ask for another way |
| D | show what it could do |

The keys work while the box is empty. The session panel in the web app has the same card.

## One context for every agent

Every coding agent session, on any provider or account, is told the same shared context of the repository: the work, the last handoff, recent decisions, notes, every session and the uncommitted changes. Later requests carry only what changed. `continue <session>` carries on any session in the account you are in, with its conversation, and `note <text>` tells every agent something. **Agents**, **Context** shows it all.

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
