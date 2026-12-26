# How the code is laid out

A map of the source for people who want to change onecrew, with what each folder holds and where to add things.

onecrew is TypeScript that Node.js runs as it is. There is no build step to change it, and nothing to install before it
runs. This page says where things are. [One engine, many clients](architecture.md) says why it is built this way.

## The four parts

| Folder | Holds | May import |
| --- | --- | --- |
| `src/core/` | the engine: everything onecrew knows and does | other parts of the engine, and the terminal's text helpers |
| `src/ui/` | the terminal: the deck, the prompt, every command's words | the engine |
| `src/web/` | the local web app and the server it runs on | the engine |
| `src/modules/` | the built-in modules: `verify`, `fleet`, `budget`, `reports`, `integrations`, `founder`, `sync` | what a module is handed when it loads |

`bin/onecrew.js` starts it. `test/` holds the tests, one file for each behavior.

## How a command reaches the daemon

1. `bin/onecrew.js` checks the Node.js version and hands the words to `src/core/cli.ts`.
2. `cli.ts` answers what needs no running project by itself: `look`, `setup`, `standards`, `trust`, `modules`.
3. Anything about projects goes to `execute()` in `src/ui/commands.ts`, the one command language. The prompt, the deck and
   the web terminal call the same function.
4. `execute()` asks the workspace's daemon through `src/core/daemon/client.ts`, one JSON message to a line, over a local
   socket. The first command starts the daemon.
5. `src/core/daemon/main.ts` answers. It owns the running projects, so closing a window ends nothing.

The messages are listed in `src/core/protocol.ts`. A change to them raises `PROTOCOL_VERSION`, and an older daemon is
replaced by the next command.

## Where state is kept

| State | Where |
| --- | --- |
| Settings, logs, runs, usage, accounts, and which commands you allowed | onecrew's data folder: `%LOCALAPPDATA%\onecrew` on Windows, `~/.local/state/onecrew` elsewhere, or `ONECREW_HOME`. `src/core/paths.ts` is the only file that knows |
| Rules, checks, roles, scheduled jobs, evidence | `.onecrew/` in the repository, so a team shares them |
| The work map and handoffs | `.todo/` in the repository |
| Passwords and keys | nowhere. A vendor's own program keeps its sign-in, and a key stays in your environment |

## What each engine folder holds

**Projects**

| Folder | Holds |
| --- | --- |
| `daemon` | the background service: starts, watches and stops projects, and says why one ended |
| `services` | the services inside one project, from its Compose file or Procfile |
| `shell` | the shell tab |
| `structure` | what each folder of a repository is: app, package, tooling, tests |
| `perf` | page load captures in your own browser |
| `qa` | test cases in plain words, carried out on the real web or mobile app, with their evidence, scripts and findings |

**Work, checks and shipping**

| Folder | Holds |
| --- | --- |
| `work` | the work map, `next`, `pause`, `resume` and handoffs |
| `standards` | rules, hooks, the checks and the files setup writes |
| `testing` | finding tests, running them, and picking the ones a change needs |
| `evidence` | the evidence ledger, where each entry covers the one before it |
| `git` | git, GitHub and pull requests |
| `release` | versions, releases, rollbacks and feature flags |
| `tools` | `audit`, `insights`, `deps`, `clean` and other reports |
| `update` | which releases are newer, moving a copy to one, and the versions a company server keeps |
| `repo` | the engine's interface for a repository, and its commands |
| `workflows` | ready-made workflows and the runs of them |
| `knowledge` | the word index behind `search` |
| `schedule` | jobs that run by themselves, and their limits |

**Coding agents**

| Folder | Holds |
| --- | --- |
| `agents` | the list of coding agents, how each is found and signed in |
| `agentpane` | the Agents tab: chats, approvals, history |
| `agentops` | accounts, the queue and starting an agent in the background |
| `acp` | the Agent Client Protocol, for agents that speak it |
| `capacity` | which account has room, and when to wait |
| `routing` | which model does which kind of work |
| `runs` | the record and the event log of each run |
| `ledger` | usage and cost records |

**Company**

| Folder | Holds |
| --- | --- |
| `chat` | questions about the company, answered from what the asker may read |
| `company` | people, access, decisions, hours and leave |
| `results` | where the result of a job or an assistant goes: Inbox, GitHub issue, Google Drive, chat app |
| `roles` | the roles that watch in the background, and the Inbox |
| `host` | one web for the whole company, and a computer's connection to it |
| `hub` | the server a company runs for itself |
| `board` | the GitHub project board |
| `delivery` | where messages go: Slack, email, a phone |
| `drive` | the company's Google Drive |
| `documents` | the text inside Word, Excel, PowerPoint and PDF files, and what each connection reads |
| `business` | the business folder: products, prices, decisions |
| `assets` | logos, icons and social images |
| `site` | what search engines and AI readers see of your website |
| `connectors` | the tools the company connected, as each person may see them |
| `messages` | messages to colleagues and channels, and their answers |
| `social` | posts for the company's accounts: plans, drafts, approval, publishing and counts |
| `kickstart` | capabilities a project may need next |

**Underneath**

| Folder | Holds |
| --- | --- |
| `modules` | loading modules: built-in, paid and from other people |
| `storage` | the storage interface: files, SQLite, a remote database |
| `devicesync` | an encrypted copy of your work state for your other machines |

## Add a check

1. Add an entry to `CHECKS` in `src/core/standards/checks.ts`: an `id`, the `tiers` it runs in, and `run`, which returns
   pass, fail or skip with the reason. A check that could not run is `skip`, never `pass`.
2. Add a test that fails without it, such as those in `test/repo.test.ts`.

A check for one repository needs no code here: `onecrew standards set steps.full mycheck="npm run mycheck"`.

## Add a command

1. Add its name to `COMMANDS` and a line to `HELP` in `src/ui/commands.ts`. Help, completion and the Commands tab all read
   those.
2. Handle it in `execute()` in the same file. Keep the work in a file under `src/core/`, so the web app can use it too.
3. Give it an example in `src/ui/examples.ts`. A test names any command without one.
4. Handle it in `src/core/cli.ts` instead when it must work where there is no project.

## Add a coding agent

Add one entry to `AGENTS` in `src/core/agents/list.ts`: its command, how to install it, how it signs in and which
instruction file it reads. Nothing else lists agents. Give it an `account` only when onecrew should keep accounts for it;
then `src/core/agentops/providers.ts` says how to start it with one. Take each fact from the vendor's own documentation.

## Before you send a change

`npm ci`, then `npm run check`: types, dependency rules, the web app and every test. Commit messages are in the imperative
and signed off with `git commit -s`.
