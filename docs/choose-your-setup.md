# Choose your setup

Four ways to use onecrew, which one fits you, and the order to do things in, from one laptop to a whole company.

Start with the smallest setup that fits. You can add the next one later, and nothing you did is lost.

| You are | Use | Where it runs | Start with |
| --- | --- | --- | --- |
| one person with one or more repositories | onecrew on your computer | your computer | [Getting started](getting-started.md) |
| one person who also wants people, decisions and products recorded | the company setup | your computer and a private GitHub repository | [Set up your company, products and repositories](set-up-your-company.md) |
| a team that wants one address for everyone | a company server | a Linux server of yours | [Run a company server](company-server.md) |
| someone whose company already has a server | your computer, connected to it | your computer | [Connect your computer](connect-your-computer.md) |

## What runs where

| | On each person's computer | On the company server |
| --- | --- | --- |
| Code, files, running projects | yes | no |
| Coding agents and their sign-ins | yes | only an agent for the chat, and agents people add for their own jobs |
| Pull requests, issues, workflow runs, releases | yes | yes, for the repositories your GitHub teams have |
| Tests on your own devices, quality checks | yes | the Releases page can ask your computer to do them |
| Role assistants | yes | yes. Those that work through a coding agent need one signed in there |
| Company settings | yes, from the company repository | yes |
| People, decisions, the work map, the Inbox | yes, from the company repository | yes |
| The chat about the company | yes | yes |

With a company server, a computer is optional: people who do not run code or coding agents need only a browser. The server's
menu shows every page.

## The order for a whole company

Do these once. Each is one guide, and each ends with how to check that it worked.

1. **Owner:** [install onecrew and run your first project](getting-started.md) on your own computer.
2. **Owner:** [set up the company, its products and repositories](set-up-your-company.md).
3. **Owner of the GitHub organization:** [set up GitHub for your company](github-app.md).
4. **Owner or administrator:** [run the company server](company-server.md). Skip this and step 3 if you work alone.
5. **Owner:** [bring your team in](onboard-your-team.md).
6. **Everyone:** [use the company server, page by page](company-server-pages.md).
7. **Each person who works with code:** [connect your computer](connect-your-computer.md).
8. **Owner, optional:** connect [Google Drive](google-drive.md), [Slack](connect-slack.md), or
   [Teams, Discord, WhatsApp and Telegram](messages.md#connect-a-service).

## What you need before you start

| For | You need |
| --- | --- |
| your computer | nothing to try it. For everything on this page: Node.js 24 or newer, git, and the [GitHub CLI](https://cli.github.com) signed in with `gh auth login` |
| the company setup | a GitHub organization, and to be one of its owners if you will invite people |
| the company server | a Linux server with Docker, a domain name you can point at it, and ports 80 and 443 open |

Something not working? See [Troubleshooting](troubleshooting.md).
