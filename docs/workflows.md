# Workflows

Ready-made ways of working for development, quality, operations, architecture, product and business, with the points where you decide.

Agents are fast at the wrong thing when there is no order to follow. A workflow is the usual order for one kind of work,
with the points where you decide. Use one by hand, or let your agent do its steps and stop where you are needed.

## Pick one

```
onecrew workflow                                    all of them, by kind of work
onecrew workflow suggest "checkout page crashes"    which one fits
onecrew workflow show bugfix                        its steps and gates
```

| Area | Workflows |
| --- | --- |
| development | `feature`, `bugfix`, `refactor`, `dependencies`, `spike` |
| quality | `test-plan`, `bug-triage`, `release-check` |
| operations | `deploy`, `incident`, `restore-drill` |
| architecture | `design`, `threat-model` |
| product | `idea`, `mvp`, `spec`, `weekly` |
| business | `pricing`, `launch`, `support`, `money` |

`feature` is: say what and for whom, study what exists, plan, **you approve**, implement, checks, review,
**you approve**, pull request.

## Work through it

```
onecrew workflow start feature "let users export invoices"
onecrew workflow next                  the step you are on, and the prompt to give an agent
onecrew workflow done "<result>"       finish it
onecrew workflow approve               your yes at a gate
onecrew workflow back plan "<why>"     redo from a step
onecrew workflow status                every run
```

| Step kind | What passes it |
| --- | --- |
| agent | you or an agent record the result |
| person | you do it and say what happened |
| approve | only a person; refused inside an agent session |
| command | the command exits 0; it cannot be marked done by hand |

A run is kept where your storage plan keeps workflow state: on this computer in SQLite by default, or in PostgreSQL
when the plan says so, which is how a team carries on from the same step on another machine. Runs are not saved in the
repository, so a teammate who pulls it does not see yours. Text that looks like a secret is not recorded.

## Let the agent drive

```
onecrew workflow run            do the agent and command steps until a person is needed
onecrew workflow run --edit     also allow the steps that change files
```

Each step goes to your [agent accounts](agent-accounts-and-usage.md), with what earlier steps recorded. A step that
only reads is started in the agent's read-only mode. A step that changes files needs `--edit`, and in every built-in
workflow comes after an approval. The agent is told not to commit, push or merge. A failed check, a limit or an empty
answer stops the run with the step still open.

## Let your role assistants take their steps

Some steps belong to a [role assistant](roles-and-inbox.md): in `feature` and `bugfix` the developer plans and builds
and QA checks the result, in `launch` marketing drafts, in `money` and `pricing` the CFO reads the numbers.
`onecrew workflow show feature` says which.

- **The role is on** (`onecrew role on developer`): `onecrew workflow run` gives the step to it, and the record names it.
- **The role is off:** the step is any agent's, or yours with `onecrew workflow done`. That is how you keep a role for
  yourself.

A role takes only what it is allowed. Every role reads; the developer alone may change files, only in a step after your
approval and only with `--edit`. A step that changes files is refused to any other role, whatever the workflow says.
Every gate, and everything that publishes, spends or reaches a customer, stays with you.

`onecrew role setup solo-founder` switches on the roles, their schedule and these workflows in one answer.
`onecrew reliability roles` shows how each one does: what it finished, what you turned down, and what it cost.

> Note: Refusing approvals inside an agent session catches the ordinary case. It is a guard, not a security boundary:
> keep agents' permissions and branch protection as your real limits.

To ship a version, [Releases](releases.md) records each stage, runs your deploy commands and measures delivery.

## Make it yours

```
onecrew workflow customize feature     copies it to .onecrew/workflows/feature.json
```

Edit the file and commit it: it replaces the built-in for the team. Add a new file with a new `id` for a workflow of
your own. In a monorepo a project's `.onecrew/workflows/` replaces the repository's for work in that project. Each step
has `id`, `kind`, `title` and `do`; a `command` step has `command`, and `"edits": true` marks an agent step that
changes files.

The built-ins are sensible starting points, not a certified method. The business ones prepare material and decisions;
they are not legal, tax or financial advice.

> Unverified: tested with a stand-in agent; no workflow has been driven by a signed-in model here.
