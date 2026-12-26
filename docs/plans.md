# What is free

Everything in onecrew is free, on every machine you use. What that covers, what needs an account, and how paid modules may come later.

Everything in onecrew is free: for one person or a company, on as many machines as you use. The product is open source under **Apache-2.0**.

| Area | What you get |
| --- | --- |
| **Run and watch the workspace** | projects, services, recovery, the console and the deck, on screen and in the browser |
| **Setup** | the guided setup, including what a repository already has |
| **Standards** | rules, hooks, one check command, CI, and five policy packs with reviewed waivers |
| **Session continuity** | the work map, issue import, next, resume, pause and handoffs |
| **Verified delivery** | gates, a guard against weakened tests, a tamper-evident evidence ledger, a second agent's review, and approval bound to the exact change |
| **Testing** | your own tests by tier, only the ones a change reaches, flaky test history, a coverage floor |
| **Coding agents** | Claude Code, Codex, Gemini and others on your own accounts, several at once in separate worktrees, or the same task side by side. A company server runs Claude Code and Codex |
| **Cost** | usage by agent, model and project, with spending limits that stop a run |
| **Git and GitHub** | all of it |
| **Company OS** | people, access, decisions, hours, leave, roles that work in the background, the hub and the Drive |
| **Your own company server** | one onecrew for the whole company on a server of yours, with GitHub sign-in and each person's own access |
| **Company chat** | questions about the company, its records and its code, answered from what the person asking may read |
| **Release pipeline** | a version from development to test, staging and production, with checks, bugs filed, and a go or no-go at each step |
| **Founder tools** | finance model, data room readiness, investor and launch packs, playbooks, business files and brand assets |
| **Reports** | what was done and proven, as a page or a PDF |
| **Integrations** | Linear and Jira issues in; evidence out to pull requests and Slack |
| **Sync** | your settings, accounts without their secrets, usage and history on your other computers, encrypted, through a folder they all reach. The work map travels with git |
| **Toolbox** | audit, review, dependencies, health, scheduled checks and your own tools |


Free does not mean finished. Each capability carries its own status (verified, built, planned or later) on the [capability list](https://onecrewos.com/features.html).

> Built: Every module in this table runs with no sign-in and no license, and is covered by automated tests. Not verified yet: Windows and macOS for all of them, and the real Linear, Jira, GitHub and Slack services, which the tests replace with stand-ins.

## What needs an account

Two things go through our server, so they need a free [onecrew account](account.md): sync of a repository's work state between your machines, and share links for reports. Accounts are not open yet; until they are, [sync through a folder](session-continuity.md) every machine can reach, and send a report as a file.

## If paid modules come later

There is nothing to buy today. New, separate paid modules may be added later. onecrew already knows how to load one: a paid module is a signed package that you install yourself, it says what it needs before it runs, and if its license ends only that module stops. The engine has no hidden "if paid" switch, and a test in the public repository fails if one appears.

## Add modules from other people

Anyone can write a module and sign it. See [Modules](modules.md).
