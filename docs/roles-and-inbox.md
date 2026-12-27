# Role assistants and the Inbox

Role assistants such as the CTO, security and project manager assistants read your repositories and records in the background, and what they find waits in one Inbox for you to approve.

A role is a job someone does for the company: the CTO watches the pipelines, security looks for leaked secrets, the
project manager keeps the plan honest. In onecrew a role assistant, such as the CTO assistant, does the reading for that
job: it reads what it is allowed to read, writes down what it found
with the evidence, and puts it in your Inbox. Nothing leaves your computer until you approve it.

## Start from a company profile

`onecrew role setup` lists three profiles: a solo founder before revenue, a small team building one product, and a
company with customers and more than one team. `onecrew role setup solo-founder --objective "Faster checkout"` switches
on that profile's roles (for a solo founder: product manager, CPO, CTO, developer, QA and marketing), and names the
[workflows](workflows.md#let-your-role-assistants-take-their-steps) they now take steps in. Every role it switches on only proposes outside the
Inbox, may spend at most $10 a month until you raise its budget under `budgets` in `.onecrew/roles.json`, and tells
you only when it found something. A role whose connections are missing stays off, and setup says what to connect.
`onecrew role objectives "<objective>" ...` replaces the objectives later without running setup again.

## Departments, products and projects

With one repository you never see levels. When the company has more, `onecrew company scope import` proposes
departments from the people you added and a project for each repository whose product it can tell, and asks you about
the rest once (`onecrew company scope answer <repo> <product> --as <you>`). `onecrew company scope list` shows the
tree. A spend limit or switch set on a level applies to everything under it, and a narrower level can only tighten it.

`onecrew scope` shows which level you are looking at and lets you switch, for example `onecrew scope product:portal`;
`onecrew scope ..` goes back. The web pages have the same switcher. If the level you chose does not include this
repository, this repository's Inbox and run lists stay out of it and the page says why.

To see your other repositories at a wider level, set your company hub once with `onecrew scope hub https://<address>`
and sign in with `onecrew hub signin --hub <address>`. Each repository sends its summary with
`onecrew hub report --to <address>`. The Inbox, briefings, role runs, spend and work list then add the other
repositories in that level, marked with where they come from. You answer their items in their own repository or on
your phone.

## See the roles

```
onecrew role
onecrew role show cto
```

Each line says where the role comes from (built in, your own, or this repository's), whether the engine reads for it
or an agent does, when it runs, and whether it is on. A role that reads or writes something you have not connected says
what it still needs.

## Set one up in one step

```
onecrew role on cto --connect --repository your-org/your-app
```

`--connect` connects what the role reads and switches it on. `role on` without it says what is missing. The options for what a
role may need:

| Option | Gives |
| --- | --- |
| `--repository your-org/your-app` | a repository to read; repeat it for more |
| `--objective "Faster checkout"` | an objective to weigh findings against; repeat it for more |
| `--month-budget 500 --spent-in 2026-11=420` | the month's budget and what past months cost, for the finance role |

In the browser, press **Set up** on the role's card.

## Connect what the roles use yourself

```
onecrew role connect ci
onecrew role connect github-issue
onecrew role on cto
```

GitHub is reached with your own sign-in (`gh auth login`). Say which repositories the roles watch; the first is also where they
propose issues:

```
onecrew role repositories your-org/your-app your-org/your-site
```

In the browser the same is on **Settings**, **Connections** and on **Company**, **Assistants**. On a company server, see
[Use the company server, page by page](company-server-pages.md#assistants).

`dependency-alerts`, `calendar`, `drive` and `messages` can be named by a role as something it reads, and nothing reads them yet.

## When roles run

Each assistant has its own time. To choose another, press **When it runs** beside it on the Assistants page, or:

```
onecrew role schedule cto "weekly mon 09:00"
onecrew role schedule cto manual     # only when somebody asks
onecrew role schedule cto usual      # back to its own time
```

Switching a role on adds one job to `.onecrew/schedule.json` at the role's `cadence`, and the runner on this computer
(`onecrew schedule install`) runs it from then on. A role that listens for `ci-failed`, `release-published` or
`issue-labelled` also turns on the `role-events` job, which looks at the watched repositories every 15 minutes and starts
each listening role once per new event. The first look only notes what is already there. Switching a role off removes
its job and keeps its findings.

```
onecrew role watch        # look for new events now
onecrew role runs         # when each role ran, and what started it
```

A role does not start when one more run could take it past its monthly `budget`. The run is logged as refused and the
Inbox says so once for the month. An agent role's run counts what the agent says it cost, or its whole per-run budget
when the agent does not say.
`onecrew role spend` lists this month's spend per role against its budget, with how its runs ended; the Runs page
shows the same for the roles that ran.

### Roles that read through your coding agent

The architect, QA, team lead and developer assistants run on your own [agent account](agent-accounts-and-usage.md), on
their cadence like the others. For each run onecrew fetches what the role may read from the repositories named in
`.onecrew/roles.json` with your GitHub sign-in: open issues, open and recently merged pull requests, pipeline runs and
releases. The agent gets it as quoted text, is started read-only in this repository, and its answer is checked before
anything reaches the Inbox. An answer that cannot be read, or an account at its limit, is a failed run with its reason
in `onecrew role runs`. What is fetched goes to that agent's provider, as it does when you ask it yourself.

## Run a role and read the Inbox

```
onecrew role run security
onecrew inbox
onecrew inbox show I-0002
```

The Inbox lists the most severe items first, then the newest. A role that finds the same thing again updates the item
you already have instead of adding one.

## Approve, reject or send back

```
onecrew inbox approve I-0002          # shows what it creates, and where; writes nothing
onecrew inbox approve I-0002 --yes    # creates it once and prints its link
onecrew inbox done I-0005             # you have seen it; nothing is created or sent
onecrew inbox reject I-0003 --reason "we accept this risk"
onecrew inbox return I-0004 --reason "name the failing runs"
```

An item can become any of these, whatever the assistant proposed, and an item that proposes nothing can too:

| `--to` | What is made | Also takes | Needs |
| --- | --- | --- | --- |
| `issue` | a GitHub issue, filled to the repository's issue form | `--repo`, `--type`, `--title`, `--text` | GitHub sign-in |
| `document` | a file on a branch of its own, with one draft pull request | `--repo`, `--folder`, `--title`, `--text` | GitHub sign-in |
| `drive` | a file in a folder of the company Drive | `--folder`, `--title`, `--text` | the company Drive, see [Google Drive](google-drive.md) |
| `chat` | a message to you | `--app`, `--title`, `--text` | that chat app linked to you |

For example, `onecrew inbox approve I-0005 --to issue --repo your-org/your-app --type task --yes`.

If an issue for the same finding is open, it gets a comment; if it was closed, a new issue names the old one. When
something cannot be made, the item stays in the Inbox with the reason and you can try again. A text that holds what looks
like a secret is refused. A rejected finding does not come back unless it gets worse. Sending a matter back gives it to
the assistant that wrote it with your reason, 200 characters at most; it comes back to you when that assistant finds it
again.

## Keep roles running while this computer is off

Run the schedule on a computer or server you control with `onecrew schedule serve --runner office-box`, then say what
that runner has connected and move a role there:

```
onecrew role connect ci --runner office-box
onecrew role place cto office-box      # onecrew role place cto here brings it back
```

A role is not moved to a runner that lacks something it reads or writes. The runner keeps its own sign-ins.

Its results reach your Inbox by themselves through a folder both machines reach, such as a shared drive:

```
onecrew schedule serve --runner office-box --relay /mnt/shared/onecrew   # on the runner
onecrew role relay /mnt/shared/onecrew                                    # here, once
```

The runner writes its results there after each round that ran a job, and the daemon here reads every runner's file each
minute; `onecrew role pull` reads it now. A finding you already have is updated, never added twice, and one you rejected
stays rejected unless it got worse. A file that cannot be read is named and tried again next round. Without a shared
folder, run `onecrew role export > results.json` on the runner and `onecrew role import results.json` here.

## Documents

A role that writes plans or reviews names a folder for them in its pack:

```
outputs: [inbox, repo-doc]
autonomy:
  repo-doc: propose
folders:
  repo-doc: .docs/plans
```

Connect it with `onecrew role connect repo-doc`. Approving such an item puts the document in that folder on a branch of
its own and opens one draft pull request; approving the same finding again later updates that pull request. Nothing is
merged for you. A role with `drive-doc` proposes a file in the company Drive instead.

## In the browser

`onecrew ui start` prints a sign-in link. It opens on the Inbox page, and the pages beside it are Reports, Roles,
Connections, Runs, [Posts](social-posts.md) and [QA](qa-runs.md). They work on a phone-sized screen and need no keyboard shortcuts. Each page reads and changes the
same things the commands above do, so an item approved in the browser shows as done in the terminal and is never written
twice. Each button on an item says what it does, and nothing is created or sent before you have seen the text, changed it if you like and pressed the button. Trying,
prompting and recording a role stay in the terminal; on the **Assistants** page, **Run now** runs one that needs no coding agent.

## Roles that ship

| Role | Reads | What it brings you |
| --- | --- | --- |
| CTO | pipelines | A repository whose last ten pipeline runs all failed |
| Security | the repository | A file that holds what looks like a secret (the value is never shown) |
| Project manager | the work map | Work nobody holds, blocked work, work past its due date, claims gone quiet |
| Product manager | open issues | Issues nobody touched for 60 days, and pairs of issues that look like the same request |
| CPO | open issues, the objectives | An objective no open issue works toward, with a proposed epic |
| Designer | the screens in the repository | A screen that labels one action two ways, or uses one label for two actions |
| CEO | every role's findings, the objectives | The weekly company review: at most five decisions, once every weekly role has run |
| CFO | a spending sheet in the repository | A month whose spending passed the monthly budget |
| Chief of staff | the Inbox, company records, the objectives record | The daily digest: each open Inbox item once, then the chief of staff and decision analyst reports, including objectives that share a rank, are past due or have no owner |
| Marketing and sales | the repository's documents | No launch plan, with a proposed launch checklist |
| HR and people | commit history | One person wrote more than seven in ten of the last commits |
| Project coordinator, knowledge curator, decision analyst, security reviewer | company records | The read-only company reports |
| Architect, QA, team lead, developer | code, pull requests, issues | They read through your coding agent, on your account. QA says no-go when the default branch's tests fail; on its schedule the developer writes only to the Inbox; in a [workflow](workflows.md#let-your-role-assistants-take-their-steps) it builds the plan you approved. It never pushes |

How well the roles that read without a model find what they should is measured on small fixture companies with
planted problems, by precision (how many findings were right) and recall (how many planted problems were found). The
test suite fails when either falls below the value they were released with. Agent roles, the CEO and the company report roles are
not measured this way: the first need a model, the others write briefs rather than findings.

The CEO writes the weekly review on Friday afternoon, after every switched-on weekly role has run that week, finished or
failed; until then it says which roles it waits for. The same problem raised by two roles is one decision. Decisions are
ranked by severity, then by how long they have been open, and each names its findings, so `onecrew inbox` shows the
evidence.

The CPO and CEO read `objectives`, and the CFO reads `finance`, both in `.onecrew/roles.json`:

```json
{ "objectives": ["Faster checkout", "Offline mode for field teams"],
  "finance": { "file": "finance/spend.csv", "monthBudget": 1000 } }
```

The chief of staff reads a separate, ranked record with an owner and a due day for each objective:
`onecrew company objective add "Launch the pilot" --rank 1 --owner dana --due 2027-03-31`. Two active objectives with
the same rank are reported as conflicting priorities.

The spending sheet is a CSV of `month` (YYYY-MM) and `amount` rows inside the repository; a file outside it is not read.

## Make an assistant yours

```
onecrew role customize architect --instructions "We sell to small shops. Prefer simple designs."
onecrew role customize architect --account codex --model <model> --effort high
onecrew role results ceo drive:<folder>,slack
onecrew chat "What should we simplify first?" --as architect
onecrew chat instructions "Numbers first, in a table" --assistant architect
onecrew inbox send <id> github:acme/shop
```

The CEO, CFO and other assistants that OneCrew works out itself have no agent to instruct; they have only **Results**.
`role customize` is for everyone and is saved in the company repository, so write no secret in it; one that looks like a secret is
refused. `role results` and `chat instructions` are only yours. In the browser these are **Customize**, **Results** and **For me** on
the assistant's card, and **Send** on a report. None of them lets an assistant read or write more than before.

## Your own roles

A role is a `SKILL.md` file in the Agent Skills format. Put one in `.onecrew/roles/<name>/SKILL.md` to share it with
the repository, or in the `roles` folder of onecrew's data folder for yourself. The front matter says what it reads
(`sources`), what it may produce (`outputs`), when it runs (`cadence`, `events`), how far it may go for each output
(`autonomy`: report, propose or act), what it may spend (`budget`: run and month, in dollars) and the model size
(`model`: small, medium or large). The size means the matching model of the provider whose account runs the role: small
is its light model, medium its standard model and large its heavy model in the model catalog, so editing `models.json`
changes them. `onecrew role show <name>` names the model for each provider. A role can act only on the Inbox: every
write elsewhere waits for you. `edits: workflow` lets a role change files, and then only in a workflow step after your
approval; without it, a step that changes files is refused to the role.

Text a role reads from issues, documents or messages is treated as untrusted: it reaches an agent only as quoted
evidence, and a finding that rests only on an instruction found in that text is dropped.

## On a phone

Open your [company server's](company-server.md) address on the phone and add it to the home screen. The Inbox there works
while your computer is off. The pages on your own computer open only on that computer.
