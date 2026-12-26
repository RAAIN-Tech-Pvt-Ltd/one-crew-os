# Run the company in onecrew

Keep your people, what each may reach, the decisions that need an approval, hours and leave in one place, with every rule checked by the same commands in the terminal and the browser.

This guide follows one small company from its first person to its first hire and the hire's first week. Every step
is a command that works today. Where a step has not been tried against a real GitHub organization or a live database, the
guide says so. The examples use a company called acme with a CEO, Dana, and a new engineer, Lee.

New here? [Choose your setup](choose-your-setup.md) has the steps in order, with a server and your team. This page is the detail
of each command.

## Set it up in one pass

```
onecrew company setup
```

walks through the parts below in order: you as the company owner, your GitHub organization, departments, the
repositories that hold company knowledge, the sign-in rule, the company Google Drive and where records live. Each part
shows what is already recorded and offers only what is missing, and each is saved as soon as it is done, so you can stop
with `quit` and carry on later. GitHub is only read. Creating folders in your Drive is asked separately.
`onecrew company setup --yes` only shows where each part stands, and `--part 4` opens one part alone. In the browser it is a form
under **Settings**, **Setup**. `onecrew setup` offers the same thing as its Company OS
step, right after your other choices are saved. The steps that follow are the commands it runs, for when you want to do
one part by hand.

[Connect Google Drive](google-drive.md) shows each click. onecrew makes the missing folders there (knowledge, policies, legal,
finance, HR and each department) and does not change who may open them in Google Drive, so read that guide before you share
the top folder.

## 1. Add yourself and read your organization

Until the company has an owner, anyone can be added, so add yourself first as `company_owner`. After that, adding a
person is a hire (step 5). People are matched by their GitHub user id, so a renamed login
still finds them.

```
onecrew company people add dana --github-id 1001 --login dana --email dana@acme.test --department ops --position CEO --authority company_owner
onecrew company people import --org acme --as dana
onecrew company people whoami
```

`import --org` reads the organization's teams, their members and the repositories each team reaches, with the `gh`
sign-in on this computer. It only reads. `whoami` names the employee your GitHub sign-in belongs to.

## 2. Make everyone prove who they are

```
onecrew company signin require --as me
```

From now on a typed `--as dana` is refused wherever a person is named: company commands, hours, leave, `me`, search and
Inbox answers. `--as me` is the only way to say who you are, because GitHub vouches for it. Only a company owner or a
system administrator, signed in, turns this on or off. `onecrew company signin status` says which applies.

## 3. Set departments and access limits

```
onecrew company scope import --apply
onecrew company scope add department eng --name Engineering
onecrew company scope policy department:eng --access outside=read --as me
onecrew company scope show department:eng
```

`scope import` adds a department for each one your people belong to and a project for each repository whose product is
certain, and asks one question for each repository it cannot place. `scope add` adds a department before anyone is in
it. A policy only takes access away: here, people outside engineering may at most read engineering's repositories,
whatever their GitHub team grants. Search, `me` and `people show` go by what the policy allows. GitHub itself is not
changed; the security reviewer lists every team that grants more than the policy allows, so someone can tighten it.

## 4. Decide who approves what

```
onecrew company authority
```

lists who approves each kind of decision: policy, budget, hiring, external communication, compensation, offboarding,
timesheets and leave. A company changes any of them in `.onecrew/company/authority.json`. Three rules hold everywhere: an
agent never approves, nobody approves their own proposal (except an owner's hire, step 5), and an auditor never decides.
Whoever may approve a decision may reject it while it waits, and its proposer may take it back.

## 5. Hire someone

A company owner adds people directly: leave `--decision` out and the decision is recorded for you. Anyone else proposes a hire,
and someone who may approve it does. To ask for two people every time, run `onecrew company hiring two --as me`. To add everyone in your GitHub
organization at once, see [Bring your team in](onboard-your-team.md).

```
onecrew company decision propose "Hire Lee as a backend engineer" --action hiring --artifact offers/lee.md --as hr-assistant --agent
onecrew company decision approve D-0001 --reason "budget agreed in December" --as me
onecrew company people add lee --github-id 1002 --login lee --email lee@acme.test --department eng --position Engineer --authority employee --manager dana --as me --decision D-0001
```

The approval keeps a fingerprint of `offers/lee.md`. If the offer changes afterwards, the decision shows as stale and
needs approving again before anyone acts on it.

## 6. Give the new person their access

```
onecrew company people onboard lee --team eng --repo acme/app=write --as me
```

Onboarding runs only on Lee's approved hiring decision. It invites Lee to the organization, adds them to the team, grants
the repository permission, and then reads each grant back from GitHub. A grant above the company's access limit is
refused. Until Lee accepts the invitations the command lists what it waits on; run it again afterwards and it finishes,
sending nothing twice. `onecrew company people show lee` says whether onboarding is complete.

It also lists what Lee does themself: their own Claude account and Project, the Project instructions their lead shares,
and installing Claude Code. Lee's Google account is made in Google Workspace; what Lee may
open in the company Drive then follows from department and authority: `onecrew company drive layout --as lee` shows it.

These GitHub calls are tested against a stand-in for GitHub, not yet against a real organization.

## 7. A week of work

Lee records hours and asks for leave; Dana approves both.

```
onecrew clockin --project app --as me
onecrew clockout --as me
onecrew timesheet submit --as me
onecrew hr leave request --from 2026-12-24 --to 2026-12-26 --kind annual --reason "family visit" --as me
```

Dana sees what waits for her with `onecrew timesheet pending --as me` and `onecrew hr leave pending --as me`, and approves
with `onecrew timesheet approve lee --as me`. A rejected week comes back with the reason and opens for changes.

`onecrew me --as me` answers "what is mine today": your hours and leave, what waits for your decision, and the
repositories and people you can reach. Two people see different things, because each part comes from what that person
can actually reach. `onecrew search "launch price" --as me` searches only what the asking person may read.

## 8. The same records in the browser

`onecrew ui start` prints a sign-in link. The People page lists each person with their department, position, manager,
teams, the repositories they may reach and whether onboarding is complete; it shows no email address. The Decisions page
lists decisions newest first with their state and who may approve them, and approves (after asking you to confirm) or
rejects an open one with a reason. It calls the same approval the terminal does, so every rule above holds, and with the
sign-in required the person deciding is the GitHub sign-in on that computer. People are added, synced from GitHub, invited and
onboarded on the People page, and decisions are proposed on the Decisions page.

## 9. Where the records live

Hours, sessions, leave and workflow runs are kept in one SQLite file on this computer by default, never in the repository. A team that
wants them on a shared PostgreSQL server changes the storage plan:

```
onecrew storage plan default team
onecrew storage plan default team --yes
```

The first command says how many records would move; the second copies them, reads each one back, and only then saves the
plan. The old copy is left, so setting the old provider again undoes the change. The address of the server comes from
`ONECREW_RECORDS_URL`.

## 10. Look into Drive and Slack from here

Your company connects a tool once. After that, each person reads through OneCrew what the tool itself lets them read, and
nothing else:

```
onecrew company connector list
onecrew company connector places slack --as me
onecrew company connector items slack C012AB3CD --as me
onecrew company connector changes drive --since 24h --as me
onecrew company connector add slack C012AB3CD "The release is out" --as me
```

A private channel is open to its members only, and a restricted document to the people it is shared with. Anything else is
answered with "there is no such thing here, or you may not open it", so nobody learns that it exists. Direct messages are
never read. Nothing can be deleted or changed, and `onecrew company connector audit` shows who opened or wrote what.

For Google Drive, follow [Connect Google Drive](google-drive.md). On a company server, [connect Slack](connect-slack.md) with a
button. On a computer, a company owner or system administrator allows it with
`onecrew company connector connect slack --secret-env SLACK_READ_TOKEN --as me`, which also names the few permissions
its Slack app needs.

## 11. When someone leaves

```
onecrew company people offboard lee --as me --transfer-to dana
onecrew company people offboard lee --decision D-0002
```

The first command proposes an offboarding decision and revokes nothing. From then on Lee can still read and record hours,
and approves, rejects, hires and changes nothing. Once someone with the authority approves it, the
second passes Lee's open issues and pull requests to Dana, ends what the company Drive shares
with Lee by name, removes Lee from their teams and as a direct collaborator, and reads each change back. No file is
deleted. Lee is marked offboarded only when nothing remains, and the command names what only you can end, such as Lee's
Google account. Decisions Lee wrote stay under
their name.

## Not there yet

- Making a Google Workspace account or changing a Google group: onboarding and offboarding say what to do there.
- A real GitHub organization, Google Drive and Slack: all three are tested against stand-ins.
- Offboarding in the web pages: it runs in the terminal.
- Requiring the sign-in on a computer with no `gh` sign-in of its own. For a shared server, use a
  [company server](company-server.md), where each person signs in with GitHub.

The technical detail behind each step is in the project records: the [employee registry](https://onecrewos.com/records/docs/features/employee-registry.md), the [decision register](https://onecrewos.com/records/docs/features/decision-register.md), [company scopes](https://onecrewos.com/records/docs/features/company-scopes.md), [timesheets](https://onecrewos.com/records/docs/features/timesheets.md), [leave](https://onecrewos.com/records/docs/features/leave.md) and the [storage plan](https://onecrewos.com/records/docs/features/storage-plan.md).
