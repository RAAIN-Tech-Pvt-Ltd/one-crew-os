# Connect your computer to the company server

For each person in the team, from signing in for the first time to running your projects with the company beside them.

Your company has a onecrew address, such as `https://crew.example.com`. You can use it in a browser right away, and many people
need nothing more: steps 1 and 2 are enough for them. Connect your computer as well to run projects and coding agents, and to let your own agent answer the chat. It takes about ten minutes.

## Step 1: Accept GitHub's invitation

If your company invited you, GitHub sent an email. Accept it, or open `https://github.com/<your company>` and accept there.

## Step 2: Sign in to the server

1. Open your company's address and press **Sign in with GitHub**.
2. Copy the short code, open the GitHub page it links to, and type the code.

You land on your Inbox. If it says you are not an active employee in the registry, ask a company owner to add your GitHub username.

## Step 3: Install onecrew on your computer

Windows, in PowerShell:

```
irm https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/main/scripts/install/install.ps1 | iex
```

macOS and Linux:

```
curl -fsSL https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/main/scripts/install/install.sh | sh
```

Then check it in a new terminal: `onecrew --version`. If that fails, see [Installation](installation.md).

## Step 4: Get your code and set it up

```
gh auth login
gh repo clone acme/shop
cd shop
onecrew setup
```

Choose **Just this repository**: your company is already set up. Use your own repository in place of `acme/shop`. With several
repositories, clone them into one folder and run setup in that folder.

## Step 5: Connect

```
onecrew host connect https://crew.example.com
```

It prints a code. Type it on the GitHub page, and wait for `Connected to https://crew.example.com`. You can do the same on the
**Company server** page of the web app on your computer.

Check it with `onecrew host status`.

## Step 6: Open your pages

```
onecrew ui start
```

It prints a link to the web app on your computer. At the top of its menu is a switch:

| Choice | Shows |
| --- | --- |
| **My computer** | your projects, coding sessions, files and devices |
| **Company** | every page of the company server, as you: people, decisions, assistants, inbox, repositories and settings |

The number on **Company** is what waits in your inbox there. What you change under **Company** is changed on the server, with
the same rules as on its own page. Nothing is copied to your computer.

GitHub, Google Drive and Slack are connected on the server's own page, because their sites send you back there.

In a terminal, the same is:

```
onecrew host show                 # the pages you have there
onecrew host show people
onecrew host do                   # what you may do there
onecrew host do decision-approve id=D-1
```

Add `--json` to `show` for a script. `do` asks first where the page would; `--yes` answers it.

| Page | Where |
| --- | --- |
| People, Decisions, Tasks, Inbox, Assistants, Connections, chat | the company's address |
| Git, QA, Releases | the company's address for what GitHub holds; your computer for your files and devices |
| Projects, Checks, Agents, Scheduled jobs, Runs | the company's address for the repositories and your jobs on the server; your computer for what runs there |
| Settings | company settings in both; settings of your own on your computer |
| Posts | the company's address; your computer for accounts signed in there |

Every page of the server is explained in [Use the company server, page by page](company-server-pages.md).

## Let the server start tests on your computer

This is off until you turn it on. Only you can start something on your computer from the server.

```
onecrew host runs tests
```

| Choice | Allows |
| --- | --- |
| `off` | nothing |
| `tests` | tests, and the steps before production |
| `all` | every step, production included |

Then open **Releases** on the server.

## What the server can see

Your files, code and agent sign-ins stay on your computer. While you are signed in and OneCrew runs, it sends by itself:

| Sent | Who sees it |
| --- | --- |
| names, counts and states of your projects and agent runs | whoever may see those projects in the company |
| the titles in your Inbox | you |
| your agent conversations, notes and rules, with secrets masked | you, on the **Agents** page |
| clocking in and out, also what you did offline, with its own time | you and whoever approves your week |

Whoever runs the server machine can read its disk. Connecting turns the conversations on; turn them off, or all of it:

```
onecrew host sync conversations off
onecrew host sync off
```

`onecrew host sync` says when it last worked and what still waits. **Server** in the web app has the same switches.
Conversations already kept are deleted on the server's **Agents** page. `onecrew host conversations` lists them, and
`onecrew host conversations open 1` carries one on at another computer.

If you allow runs, the server also gets what the Test and release
page shows. If your computer answers a chat question, the answer goes to the server so you can read it there.

## If something goes wrong

| You see | Do this |
| --- | --- |
| "but the sign-in ended" | it ends after a week without use, or after 30 days: run `onecrew host connect` again |
| the server says your computer is not connected | onecrew must be running: `onecrew ui start` |
| a chat question stays on waiting | the server has no agent, so your computer answers: keep onecrew running and [sign in to Claude Code](agent-sign-in.md) |
| "runs an older version" under **Company** | the server needs an update: an owner does it under **Settings**. Until then open its address in the browser |
| you were signed out of the browser | after a week without use, or after 30 days, you sign in again. An owner can change this under **Settings**, **General**, **People** |

To leave: `onecrew host disconnect`.
