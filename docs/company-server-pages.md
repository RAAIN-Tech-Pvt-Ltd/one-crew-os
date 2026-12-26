# Use the company server, page by page

What every page in the company server's menu is for, who sees it, and the steps for each thing you can do there.

Open your company's address, such as `https://crew.example.com`, and sign in with GitHub. You land on the **Inbox**. This guide
follows the menu from top to bottom.

## Who sees what

| Page | Company owner, System administrator | Auditor | Everyone else |
| --- | --- | --- | --- |
| Inbox, People, Decisions | everything | reads everything | what is theirs, and a directory of colleagues |
| Briefings, Assistants, Spending, Connections | reads and changes | reads | not shown |
| Tasks | yes | yes | if their teams have the company repository |
| Pull requests, Tests, Releases | every repository | reads their teams' repositories | their teams' repositories |
| Projects, Checks, Agents, Scheduled jobs, Runs | their own | their own | their own |
| Settings | reads and changes | reads | reads |
| Models | yes | no | no |
| Company server | everything | their own part | their own part |
| Setup | yes | no | no |

A page with a small laptop beside it opens on your own computer: see [the last part](#what-stays-on-your-computer).

A long list has a search, a choice to narrow it, and pages.

## Inbox

What needs you: findings from assistants, and decisions that wait for an answer.

1. Press an item to read it with its evidence.
2. Answer it:

| Button | What it does |
| --- | --- |
| **Approve and write** | does what **What approving writes** shows, such as filing a GitHub issue, once |
| **Acknowledge** | you have seen it. Nothing is written, and it moves from **Open** to **Acknowledged** |
| **Ignore** | drops it without a reason; it comes back only if it gets worse |
| **Send back** | returns it to the assistant with your reason |
| **Reject** | closes it with your reason; it comes back only if it gets worse |

## People

Add people, sync with GitHub, invite by email and finish onboarding: [Bring your team in](onboard-your-team.md).
Press **Departments** to add one, choose its lead and move people into it.

## Decisions

1. Press **Propose**. Say what to decide, choose the kind, and add links it rests on.
2. Someone allowed to decide opens **Decisions** and presses **Approve** or **Reject**, with a reason.

Press **Decided** for the record. You cannot approve your own proposal, except a hire when your company lets one owner decide.

## Assistants

An assistant reads one part of the company at its set times and reports. Those on the server start no coding agent, so they
cost nothing to run.

1. If the card says it needs something, press **Set up**. A form asks only for what is missing: the repositories to read, the
   objectives, or the month's budget. It connects what the assistant reads and switches it on.
2. Otherwise turn the switch on. The card shows when it runs next, in your own time zone.
3. Press **Run now** to see its first report at once.
4. Read what it found in the **Inbox**, and reports in **Briefings**.

Good ones to start with, because they need no connection: **Chief of staff**, daily, and **CEO**, weekly. The CEO assistant
sums up what the others found, so switch on some others too.

Architect, developer, QA and team lead work through a coding agent. They run here once an agent is signed in under
**Chat agent** on [Company server](#company-server); the card has a button that takes you there. On the server the agent has
no tools: it gets the evidence onecrew read from GitHub and answers with findings.

## Briefings

Each report an assistant sent, newest first. Empty until a reporting assistant has run.

## Spending

Every run this month: what started it, whether it finished, what it found and what it cost against its budget. Open it when an
assistant is quiet: a failed run shows its reason here.

## Connections

Two tabs. **Services** is everything the company is signed in to, each connected once by an owner or administrator:

| Service | Guide |
| --- | --- |
| GitHub | [Set up GitHub for your company](github-app.md) |
| Google Drive | [Connect Google Drive](google-drive.md) |
| Slack | [Connect Slack](connect-slack.md) |
| Teams, Discord, WhatsApp, Telegram | [Messages to colleagues](messages.md#connect-a-service) |
| Claude Code, which answers the chat | press **Sign in** beside it |
| LinkedIn, X and other social accounts | [Company posts](social-posts.md) |

**For assistants** is what the assistants may read and write. Nothing is read until you turn it on.

1. Under **Repositories your assistants read**, press **Choose**, tick the repositories and press **Save**. The first one is also
   where they propose issues.
2. Turn on what the assistants you want need:

| Connection | Turn it on for |
| --- | --- |
| CI runs, Pull requests, Releases | the CTO assistant |
| Issues | the CPO, product manager and others that read issues |
| GitHub issues they write | any assistant that proposes an issue. Each still waits for your approval in the Inbox |
| Documents they write | an assistant of your own that writes documents. Each becomes a draft pull request after you approve |

All of these use the server's GitHub sign-in. The list is empty? A company owner presses **Sync with GitHub** on **People** first.
Those marked **Not built yet** do nothing for now. Google Drive for company folders is on
the **Services** tab.

## Tasks

Shows the company repository's open work: ready, in progress and blocked, with who holds each item. Adding, claiming and
finishing work is done on a computer: [Session continuity](session-continuity.md).

## Pull requests

Choose the repository at the top right. You see its open pull requests and issues.

| To | Do this |
| --- | --- |
| open an issue | **New issue**, a title and what it is about, **Open the issue** |
| review or merge a pull request | press its title; it opens on GitHub, under your own account |
| change a file without a computer | **Edit in the browser** opens GitHub's editor: make a branch, change the file, and open a pull request there |
| read the code | **Browse the code** |

An issue made here is written by the server's GitHub account, and its text names you.

## QA

The latest runs of the repository's checks on GitHub Actions.

- **A run failed?** Press its name to read why on GitHub, then **Run failed jobs again** if it was a passing problem.
- **Start one yourself:** press **Run a workflow**, choose the workflow and the branch, and press **Run it**. GitHub accepts this only
  for a workflow whose file has `workflow_dispatch` under `on:`.

> Note: A workflow or job that deploys will deploy.

Test cases on your own browsers and phones run from a computer: [QA runs](qa-runs.md).

## Releases

What each environment runs, what was released, and publishing the next one. The checks are on [QA](#qa).

- **No environments?** GitHub lists one after a workflow job names it, with `environment: production` for example.
- **Waiting for approval:** the reviewers you set on GitHub approve it there.
- **Your computer is connected?** A button with its name opens the tests and release steps of that computer:
  [Connect your computer](connect-your-computer.md).

To publish:

1. Choose the repository and press **Publish a release**.
2. Type the version, such as `v1.2.0`. The last one is shown under the field.
3. Check the branch, add notes if you want, and tick **Pre-release** if it is not ready for everyone.
4. Press **Publish**. GitHub tags the branch and adds the list of changes.

If the repository has a workflow that runs on a release, it starts. An existing version is refused.

You see no buttons on Pull requests, Tests or Releases? Your GitHub team can read that repository and not write to it.

## Projects

Your products and projects, and the repositories of each: open pull requests and issues, the last push, the last release, and
whether the newest commit passed. Starting a project on your own machine is done on your computer.

## Checks

Choose a repository. You see the newest run of each workflow on its main branch, security alerts, whether the branch is
protected, and the files a healthy repository has. GitHub shows the alerts only if the server's sign-in may read them.

## Agents, Scheduled jobs and Runs

Your own coding agents on this server, what they do at set times, and what they did. An owner allows each person first:
[Run a job on the server](#run-a-job-on-the-server). An owner also sees when each assistant runs next.

## Settings

An owner or administrator sees the server's version first, and updates it there: [Updating](updating.md).

The rules of the company, for everyone and every computer. An owner or administrator changes them; everyone may read them.

| Setting | What it does |
| --- | --- |
| Company name | the name at the top of every page |
| Objectives | what the assistants weigh their findings against |
| Who signs in with GitHub | whether a change needs a GitHub sign-in on people's computers too |
| Adding a person needs | one owner, or two people |
| Repositories the assistants read | the first is also where they propose issues |
| Budgets | the most an assistant may spend in a month |
| Answer within | when an unanswered item of each severity is raised again |

The same list is on the Settings page of each computer, and in a terminal as `onecrew company settings`. A setting that is
only yours, such as the theme or what starts by itself, stays on your computer and is changed there.

## Company server

| Box | What it is for | Guide |
| --- | --- | --- |
| Chat agent | the Claude Code sign-in that answers everyone's questions | [Run a company server](company-server.md) |
| Company connections, also on the **Connections** page | GitHub, Google Drive and Slack for everyone, one button each. [Teams, Discord, WhatsApp and Telegram](messages.md) are on the Connections page | [GitHub](github-app.md), [Google Drive](google-drive.md), [Slack](connect-slack.md) |
| Company repository and copies | where records are saved, and what the chat may read | [Run a company server](company-server.md) |
| Who may run their own jobs here | lets a person run jobs under an account of their own | below |

### Run a job on the server

A job is a task your own coding agent does at set times, such as fixing failing tests each night, while your computer is off.

1. An owner presses **Allow a person** and chooses you.
2. Open **Agents** and sign in to **GitHub** and to one agent. Both are yours, and the agent's use is billed to you.
3. Open **Scheduled jobs** and press **Add a job**. Give it a name, what to do, the repository, when, and the most it may spend on one run.
4. Choose what it leaves: a draft pull request, or only a report.
5. Press **Run now** to try it, and open **Runs** to read the result.

Times are in the server's time zone. This needs a Linux server.

## Setup

Lists the seven parts of the company setup with where each stands: done, or to do. **Continue** goes through what is left, one
question at a time, and **Set up** beside a part opens that part alone. Each part is saved when it is done, so **Finish later**
loses nothing. It is also where you choose the repositories that hold company knowledge:
[Set up your company](set-up-your-company.md).

## The chat

Press the speech bubble at the top right and ask, for example, "Who is responsible for each product?". It answers from the
company's records and the repositories added on **Company server**, and only from those your teams have. Drag its edge to resize
it, or make it fill the page. If the server has no chat agent, your own computer answers while onecrew runs on it.

## The terminal

An owner or administrator can open a terminal at the top right, for commands that have no page yet, such as
`onecrew company people offboard`. It opens only within ten minutes of signing in: sign out and in again if it refuses.

## Posts

**Posts** is there for company owners, and for everyone who may approve what the company says outside. An owner connects the
accounts once, under **Connections**, **Social accounts**:

1. Press **Connect an account** and choose the platform.
2. The first time, the page shows where to register your company's app and the return address to give it, which is
   `https://<your address>/connect/social`. Copy the client ID and the secret back, and press **Save and go on**.
3. Give the account a name and press **Sign in**. The platform sends you back to Connections, which says it is connected.

The server writes the drafts, asks for approval and publishes at the approved time, looking every 15 minutes. Secrets and
sign-ins stay in the server's encrypted file. [Company posts](social-posts.md) explains plans, checks and approval.

## What stays on your computer

Live coding sessions, files and running projects are on your computer. [Connect your computer](connect-your-computer.md), then `onecrew ui start` opens them.

## If something goes wrong

| You see | Do this |
| --- | --- |
| "No repository is open to you yet" | a company owner presses **Sync with GitHub** on **People**; you must be in a GitHub team that has repositories |
| "not one your teams have" | ask for the repository's team on GitHub, then an owner syncs again |
| GitHub refused, with 401 or 403 | an owner opens **Company server** and presses **Sign in again** for GitHub |
| an assistant stays quiet | **Spending** says why; check its connections and repositories |
| a page is missing | your authority does not include it: see the first table |
