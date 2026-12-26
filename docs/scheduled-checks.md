# Scheduled checks

Audits, checks and your own commands run on their own on a schedule, and what they find lands on your work map.

The chores you keep meaning to do (an audit, a dependency report, the full test run, a look at the TODOs) run on their
own, on a schedule you set. A job that finds something files a work item, so the next session, yours or a coding
agent's, sees it in `onecrew next`. A job that passes leaves only a line in its history.

## Add a job

```
onecrew schedule add nightly-audit --check audit --at "daily 02:00"
onecrew schedule add full-checks --check checks-full --at "weekly sat 03:00"
onecrew schedule add lint --run "npm run lint" --at "every 6h"
onecrew schedule
```

`onecrew schedule` lists the jobs, when each last ran and runs next, and whether this computer runs them. The jobs
live in `.onecrew/schedule.json`: commit it and everyone working on the repository shares them.

| Check | What it looks at |
| --- | --- |
| `audit` | Repository hygiene with evidence: secrets, dependencies, licence, CI, governance |
| `governance` | The rules, hooks and checks are still wired |
| `security` | Secrets, dependencies and risky patterns in the working changes |
| `checks`, `checks-full` | The fast repository checks, or all of them with your tests and builds |
| `tests` | Every test suite |
| `todos` | TODO, FIXME and HACK comments |
| `journal` | The work journal has not been edited |
| `business` | The business files follow their writing rules |
| `--run "<command>"` | Your own command: a non-zero exit is a finding |

**When**, in local time: `hourly`, `every 30m`, `every 6h`, `daily 02:00`, `weekdays 09:00`, `weekly mon 08:00`,
`monthly 1 03:00`. The shortest interval is 15 minutes.

## In the browser

Open **Work**, then **Scheduled jobs**. **Add a job** asks what it does (a coding agent's task, a check, or testing the open pull
requests), when, and for an agent how far it may go and the most it may spend. Each job has **Run now**, **Pause** and **Remove**,
and under the list is what the jobs did. If nothing on this computer starts them yet, the page says so and has the button that
turns it on. **Runs**, beside it, lists every task a coding agent worked on, with the files it changed and its steps.

## Make it run on its own

```
onecrew schedule install
```

This adds one entry to your computer's own scheduler (Task Scheduler on Windows, launchd on macOS, a systemd timer or
cron on Linux) that runs `onecrew schedule tick` every 15 minutes. The tick runs whatever is due, one job at a time.
`--print` shows what it would add first, and `onecrew schedule uninstall` removes it.

A computer that was asleep or off catches up once when it is back: a job due four times while it slept runs once,
not four times.

## When your computer is often off

```
onecrew schedule export github
```

writes `.github/workflows/onecrew-schedule.yml`, which runs the same jobs at the same local times on GitHub Actions.
A job that finds something fails the run, and GitHub tells you by email. Export again after changing the schedule or
after a clock change, since cron runs in UTC.

> Note: The workflow installs onecrew from npm, and the package is not published yet. Until it is, the export works
> only in a repository that carries onecrew itself.

## What a finding looks like

A job that finds something files **one** work item, labelled `schedule:<job>`, with the lines of output that matter.
The next run that finds something adds to the same item instead of filing another, until you close it. Output lines
that look like a secret are left out, as everywhere in the work map.

| Command | Does |
| --- | --- |
| `onecrew schedule run [<job> ...]` | Run now, whether due or not |
| `onecrew schedule history` | The last runs and what they found |
| `onecrew schedule pause <job>`, `resume <job>`, `remove <job>` | Change a job |

## Choose where results arrive

Name a place once and send results there by rule:

```
onecrew deliver target add me --kind desktop
onecrew deliver rule add --target me --min-severity high --quiet 22:00-07:00
onecrew deliver test me
```

A rule can also pick by scope (`--scope product:shop`), by kind (`--kind finding`, `question`, `job-failed`), by the
role or job it came from, and can wait for an hourly or daily digest. A message says what happened, where it came from
and which Inbox item to read; it never carries the evidence or your code. Something held for quiet hours is dropped
if you answer it in the Inbox first. `onecrew deliver log` shows what was sent, held, retried or dropped. Desktop, a
file in the workspace, GitHub issues, your phone, Slack, email, Teams, Discord, Telegram and WhatsApp work today, all free.

For Slack, make an incoming webhook in Slack, put its address in an environment variable, and add `onecrew deliver
target add team --kind slack --secret-env CREW_SLACK`. For email, put the account's password in a variable and add
`onecrew deliver target add mail --kind email --to you@example.com --from crew@example.com --smtp smtp.example.com
--secret-env CREW_MAIL`. The delivery file keeps only the variable's name. Email goes over port 587 with STARTTLS, or
465 with `--smtp smtp.example.com:465`; a server that will not encrypt the connection is refused before the password is
sent.

Teams, Discord and Telegram work the same way, with the secret in a variable: the address of a Teams workflow made from
the template "Send webhook alerts to a channel" (`--kind teams`), a Discord channel webhook (`--kind discord`), or a
Telegram bot token with the chat to write to (`--kind telegram --chat @your_channel`). WhatsApp goes through Meta's
WhatsApp Cloud API: you need a WhatsApp Business account, a number and a message template Meta approved in the utility
category, with three variables for the title, the source and the Inbox item. Add `onecrew deliver target add wa --kind
whatsapp --to +15551234567 --phone-id <id> --template <name> --lang en_US --secret-env CREW_WA`. Meta charges your
account for each message it delivers, by country; OneCrew OS charges nothing. `onecrew deliver test <target>` sends one
test message.

To get each result as a GitHub issue that you can also answer from, add `onecrew deliver target add board --kind
github-issue --repo your-org/ops`. A reply of `/approve`, `/reject <reason>`, `/return <what to fix>` or `/done` on
the issue answers the Inbox item, but only from a GitHub account in your employee registry with the authority the role
asks for. Answer anywhere and the issue closes.

To be told on your phone, pair it with your company hub, switch on notifications from its Alerts page, and add
`onecrew deliver target add phone --kind push --hub hub.your-company.com`. The notification shows the title and the
role or job that sent it, nothing more, and opens your Inbox on the hub.

## Let an agent fix what was found

A finding can be handed to a coding agent:

```
onecrew fleet fix --pr
onecrew schedule add fix-findings --run "onecrew fleet fix --pr" --at "daily 03:00"
```

For each work item a scheduled job filed, the agent works on its own branch in a separate worktree. Its change is
refused if it touches more than ten files (`--max-files`), a protected path, or the rules, hooks and workflows that
would catch it; if it leaves uncommitted work; or if your checks fail. Only a change that passes is pushed, to its own
branch, as a **draft** pull request. The base branch is never pushed and nothing is merged. Spending limits are those of
`onecrew budget`. A finding that already has a branch is not paid for twice.

> Unverified: tested with stand-in agents; no model was called, and no real pull request has been opened.

## Where jobs run

Jobs run on your computer or a server you control, with no limit, and all of it is free. Planned: a hosted runner, with
room for ten jobs for each person.
