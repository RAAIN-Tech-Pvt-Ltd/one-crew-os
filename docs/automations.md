# Automations

Leave a coding job for a time you choose, and review its draft pull request when it is done.

An automation is a job for a coding agent that starts by itself. It works in its own copy of the repository, on the
accounts you signed in to, and what it keeps arrives as a draft pull request with a summary. Nothing is merged for you.

## Start from a ready-made job

```
onecrew schedule template list
onecrew schedule add fix-tests --template fix-failing-tests --at "daily 02:00"
```

Each template says what it does, how much it may spend and whether it changes anything. `report-only` keeps nothing, which
makes it a safe first run.

## Describe your own

```
onecrew schedule add checkout-refunds --agent claude --item W-1 --prompt "Keep the refund rules in docs/refunds.md" --at "daily 22:00" --budget 3
```

A job works from one source or several together:

| Source | Takes |
| --- | --- |
| `--item W-1` | Work items |
| `--issue 12,15` | GitHub issues |
| `--file docs/plan.md` | Documents in the repository |
| `--from-check security` | What a check finds, to fix it |
| `--prompt "..."` | Your own instruction |

`--mode` says what is left behind: `report` keeps nothing, `propose` opens a draft pull request, `branch` pushes a branch,
and `push` goes to the branch you name with `--target`. Nothing is kept until your checks pass.

## Choose who does each step

```
onecrew schedule edit checkout-refunds --plan-with "claude:heavy@work" --implement-with "claude:standard@work|claude:standard@home" --review-with "codex:heavy"
```

A route is `provider:model@account`, and every part is optional. `light`, `standard` and `heavy` mean a small, a usual and a
large model of any provider. Routes separated by `|` are tried in that order.

## What happens at a limit or a crash

When an account reaches its usage limit, the next route takes over. When all of them are at their limit, the job waits for
the first one to reset and carries on by itself, in the same copy of the repository. A run that was cut off by a crash or a
restart carries on the same way, and stops for good after four tries.

## Risky steps ask you

A job is `guarded` unless you say otherwise: reading and ordinary edits go through, and a risky step, such as installing a
package, waits for you.

```
onecrew schedule approvals
onecrew schedule approve <session> yes
```

A step nobody answers in time is refused. `--autonomy ask` asks about more, and `--autonomy autonomous` about less.

## Read what it did

```
onecrew schedule history
onecrew schedule history --show 1
```

The summary names the stages, the accounts, what it spent, the files it changed, the checks, the pull request and what is left
for you. In the browser, **Work**, then **Scheduled jobs** lists every job, when it runs next and what it did.

## Choose where the result goes

```
onecrew schedule results nightly inbox,github:acme/shop,slack
onecrew schedule results nightly inbox,always
onecrew schedule results nightly none
```

The places are `inbox`, `github:<owner/name>` for an issue, `drive:<folder>`, and `slack`, `teams`, `telegram`, `whatsapp` or
`discord` for a message to you. `always` also sends a run that found nothing. In the browser it is **Results** beside the job, and
in the form that adds one. A place that refuses is named in your Inbox. Secrets are taken out before anything is sent.

How your agents work for you is `onecrew chat instructions "Small pull requests" --jobs`, or **Connections**, **Your
instructions**. A job on a company server also knows your position, teams and repositories.

## Let it start by itself

```
onecrew schedule install
```

Your computer then runs what is due, and catches up once after it was asleep. To use a server you control, run
`onecrew schedule serve` there. Both are free, with no limit on the number of jobs. The times, the checks and where results
arrive are in [Scheduled checks](scheduled-checks.md).

> Unverified: tested with stand-in agents. Try `report-only` first with your own account.
