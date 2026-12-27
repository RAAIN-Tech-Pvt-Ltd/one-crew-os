# Use the company server, page by page

What every page in the company server's menu is for, who sees it, and the steps for each thing you can do there.

Open your company's address, such as `https://crew.example.com`, and sign in with GitHub. You land on the **Inbox**. This guide
follows the menu from top to bottom.

## Who sees what

| Page | Company owner, System administrator | Auditor | Everyone else |
| --- | --- | --- | --- |
| Inbox, People, Decisions | everything | reads everything | what is theirs, and a directory of colleagues |
| Assistants, Spending | reads and changes | reads | not shown |
| Reports | assistants' reports, and those of their own jobs | the same | those of their own jobs |
| Connections | their own, and the company's | their own | their own |
| Tasks | yes | yes | if their teams have the company repository |
| Pull requests, Tests, Releases | every repository | reads their teams' repositories | their teams' repositories |
| Documents | what the rules open to them; an owner opens all | what the rules open to them | what the rules open to them |
| Access | everything; an administrator reads it, and changes only what an owner lets them manage | reads everything | what they can open themselves, and why |
| Projects, Checks, Scheduled jobs, Runs | their own | their own | their own |
| Settings | reads and changes | reads | reads |
| Models | yes | no | no |
| Server | everything | what is connected | what is connected |
| Setup | yes | no | no |

A page with a small laptop beside it opens on your own computer: see [the last part](#what-stays-on-your-computer).

A page with several parts has tabs, and the address names the open one, so you can send a link to it. A long list has a search, a choice to narrow it, and pages.

## Inbox

What needs you: findings from assistants, and decisions that wait for an answer.

1. Press an item to read it with its evidence.
2. Answer it:

| Button | What it does |
| --- | --- |
| **Create GitHub issue**, **Open a pull request**, **Save to Google Drive**, **Send it to me** or **Send the message** | makes what the item proposes. You choose where it goes and change the title and text first; the result has a link |
| **Create or send** | the item proposes nothing: choose what to make of it yourself |
| **Answer it** | the assistant asked something, and reads your answer |
| **Mark as done** | you have seen it. Nothing is created or sent, and it moves from **Open** to **Done** |
| **Ask for a change** | sends it back to the assistant with what to change. Leave **Run now** ticked to have it back sooner |
| **Not useful** | removes it; it comes back only if it gets worse. A reason teaches the assistant |

Issues and documents are created as you, with the GitHub account you connected. When something cannot be made, the item
stays open and says why.

## People

Add people, sync with GitHub, invite by email and finish onboarding: [Bring your team in](onboard-your-team.md).
Press **Departments** to add one, choose its lead and move people into it.

## Decisions

1. Press **Propose**. Say what to decide, choose the kind, and add links it rests on.
2. Someone allowed to decide opens **Decisions** and presses **Approve** or **Reject**, with a reason.

Press **Decided** for the record. You cannot approve your own proposal, except a hire when your company lets one owner decide.

## Assistants

An assistant reads one part of the company at its set times and reports. Most start no coding agent, so they cost
nothing to run.

1. If the card says it needs something, press **Set up**. A form asks only for what is missing: the repositories to read, the
   objectives, or the month's budget. It connects what the assistant reads and switches it on.
2. Otherwise turn the switch on. The card shows when it runs next, in your own time zone.
3. Press **Run now** to see its first report at once.
4. Read what it found in the **Inbox**, and reports in **Reports**.

Good ones to start with, because they need no connection: **Chief of staff**, daily, and **CEO**, weekly. The CEO assistant
sums up what the others found, so switch on some others too.

Architect, developer, QA and team lead work through a coding agent. They run here once the
company has an AI account: press **Connect one** on the card. On the server the agent gets the evidence onecrew read from GitHub
and answers with findings; it cannot open the server's files.

Each card has up to three more buttons:

| Button | What it sets | For whom |
| --- | --- | --- |
| **Customize** | what your company asks of it, and the account, model and thinking it works with | everyone; an owner or administrator changes it |
| **For me** | how it works with you when you ask it in the chat | only you |
| **Results** | where a copy of what it finds goes: a GitHub issue, Google Drive or your chat app | only you |

Instructions add to what the assistant does. They never let it read or write more.

## Reports

What your assistants and your own jobs wrote, newest first. Nothing here waits for an answer: that is the Inbox. The tab **From
assistants** is for those who run the company and auditors; **Your jobs** is only yours. On each report:

| Button | What it does |
| --- | --- |
| **Mark as read** | takes the **New** mark off |
| **Ask about it** | opens the chat with the report, put to the assistant that wrote it |
| **Make an issue** | opens a GitHub issue in a repository you may write to |
| **Send** | sends it to Google Drive or to you in a chat app, when those are connected |

## Spending

Three tabs: **Runs** is every run this month, what started it, whether it finished and what it cost; **Budgets** is what each
assistant may still spend; **Team work** is what coding agents did for the company. Open it when an assistant is quiet: a failed
run shows its reason here.

## Connections

The one place where accounts are connected. It has three tabs, and each of them has parts.

**Yours**, for everyone:

| Part | What is there |
| --- | --- |
| GitHub and AI accounts | your own sign-ins on this server, for your [jobs](#run-a-job-on-the-server): GitHub, Claude Code and Codex |
| Chat apps | **Link me**, so messages reach you: [Link yourself](messages.md#link-yourself) |
| Your instructions | how the chat answers you, and how the agents of your jobs work. Only yours |

**Company**, for owners and administrators:

| Part | Guide |
| --- | --- |
| GitHub and Google Drive | [Set up GitHub for your company](github-app.md), [Connect Google Drive](google-drive.md) |
| Chat apps | [Slack](connect-slack.md), and [Teams, Discord, WhatsApp and Telegram](messages.md#connect-a-service) |
| People in chat apps | who each person is there, if they did not link themselves |
| AI accounts | Claude Code and Codex for the company: [below](#the-companys-ai-accounts) |
| Social accounts | [Company posts](social-posts.md) |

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
the **Company** tab.

### The company's AI accounts

They answer everyone's chat and work for the assistants.

1. Beside **Claude Code** or **Codex** press **Sign in** and follow its steps. You can add more than one of each.
2. Under **What answers the chat**, press **Account, model and thinking** and choose.
3. An assistant can use another one: **Customize** on its card.

Codex needs a server on Linux that is started as root, because it runs under an account of its own that can open nothing else
there. Gemini and other agents work on your own computer and are not offered on the server yet.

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

## Tests

Three tabs: **Pull requests** with how each was tested, **Environments** with the same for each place your app runs, and
**Workflow runs**, the newest checks on GitHub Actions.

- **A run failed?** Press its name to read why on GitHub, then **Run failed jobs again** if it was a passing problem.
- **Start one yourself:** press **Run a workflow**, choose the workflow and the branch, and press **Run it**. GitHub accepts this only
  for a workflow whose file has `workflow_dispatch` under `on:`.

> Note: A workflow or job that deploys will deploy.

Test cases on your own browsers and phones run from a computer: [QA runs](qa-runs.md).

## Releases

The tab **Environments** is each place your app runs, from dev to production; **Releases** is what was published. The checks are on
[Tests](#tests).

### Environments

1. Press **Add an environment**: its name, its address, which cases are tested there and, if GitHub should deploy it, the deploy
   command. It opens a pull request, because this is kept in the repository.
2. Merge the pull request, and add the secrets it names to the repository.
3. Press **Deploy**, choose the branch or tag, and leave **Test it when it is there** on. An environment that needs a person's go
   asks why it is ready, and keeps your answer on the commit.
4. Press **Test** at any time, with the cases you choose.

The result stands beside the environment, and on GitHub on the commit that is deployed there. If Vercel, Netlify or your own
workflow deploys the app, leave the deploy command empty: the tests start when GitHub is told of the deployment. For production
choose a tag under **Only tests tagged**, for cases that are safe where real people are.

- **An environment without tests?** It came from a workflow. Press **Set up tests** on it.
- **Waiting for approval:** the reviewers you set on GitHub approve it there.
- **Your computer is connected?** A button with its name opens the tests and release steps of that computer:
  [Connect your computer](connect-your-computer.md).

### Publish a release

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

## Scheduled jobs and Runs

What your own coding agents do on this server at set times, and what they did. An owner allows each person first:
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

## Access and Documents

**Settings**, **Access** shows who can open what in the company, and why. **Work**, **Documents** holds the company documents you may
open: read, search, edit and download them there. [Decide who can open what](access.md) explains both.

## Server

| Tab | What it is for | Guide |
| --- | --- | --- |
| Overview | what the server is connected to, and the command that connects your computer. Connecting is done on [Connections](#connections) | [Connect your computer](connect-your-computer.md) |
| Records and copies | where records are saved, and what the chat may read | [Run a company server](company-server.md) |
| People's jobs | lets a person run jobs under an account of their own | below |

### Run a job on the server

A job is a task your own coding agent does at set times, such as fixing failing tests each night, while your computer is off.

1. An owner presses **Allow a person** and chooses you.
2. Open **Connections**, **Yours**, and sign in to **GitHub** and to Claude Code or Codex. Both are yours, and the agent's use is billed to you.
3. Open **Scheduled jobs** and press **Add a job**. Give it a name, what to do, the repository, when, and the most it may spend on one run.
   Choose the account and the model.
4. Choose what it leaves: a draft pull request, or only a report. Then choose where the result goes: your Inbox, a GitHub issue,
   Google Drive or a chat app. **Results** beside the job changes it later.
5. Press **Run now** to try it, and open **Runs** to read the result.

Times are in the server's time zone. This needs a Linux server.

## Setup

Lists the seven parts of the company setup with where each stands: done, or to do. **Continue** goes through what is left, one
question at a time, and **Set up** beside a part opens that part alone. Each part is saved when it is done, so **Finish later**
loses nothing. It is also where you choose the repositories that hold company knowledge:
[Set up your company](set-up-your-company.md).

## The chat

Press the speech bubble at the top right and ask, for example, "Who is responsible for each product?". It answers from the
company's records, its repositories, their GitHub issues, pull requests, project boards, releases and checks, and its
[Google Drive](google-drive.md#what-the-chat-reads-in-your-drive), and only from what
your teams, your role and the Drive's sharing let you read. [Which files it reads](connections.md#which-files-in-google-drive).

- You see what it is reading and the answer as it is written. **Stop** ends it.
- The numbers in an answer open the source they name: the file or issue on GitHub, the file in Drive, or the page here. A file
  with no address of its own opens in a window.
- **+** begins a new conversation, and the clock lists your earlier ones. The bin deletes one.
- The pencil changes your last question, and the arrows ask it again.
- One person can ask 60 questions an hour.

Drag its edge to resize it, or make it fill the page. If the server has no AI account, your own computer answers while onecrew runs on it.

It knows your position, authority, teams and repositories. **Your instructions** at the top sets how it answers you, and **Ask**
puts the question to one of your assistants. Whoever answers, the sources stay those you may read.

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

Files, running projects and agent sign-ins are on your computer. Your agent conversations are there too, with a copy on
the server for you alone unless you turn that off. [Connect your computer](connect-your-computer.md), then `onecrew ui start` opens them.

## If something goes wrong

| You see | Do this |
| --- | --- |
| "No repository is open to you yet" | a company owner presses **Sync with GitHub** on **People**; you must be in a GitHub team that has repositories |
| "not one your teams have" | ask for the repository's team on GitHub, then an owner syncs again |
| GitHub refused, with 401 or 403 | an owner opens **Connections**, **Company**, and presses **Sign in again** or **Check again** for GitHub |
| an assistant stays quiet | **Spending** says why; check its connections and repositories |
| a page is missing | your authority does not include it: see the first table |
