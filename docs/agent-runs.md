# Agent runs

Every agent turn is recorded with a state and a history you can read again, and a running agent can be paused, interrupted, redirected or stopped.

Every turn you give an agent in the terminal or the browser is a run. OneCrew OS records its state (created, understanding, inspecting, planning, executing, validating, completed, failed, blocked or cancelled), the tools it used, the files it read and changed, the commands, the tests, the tokens and cost when the program reports them, and its final report. Secrets are removed before anything is written.

```
onecrew runs                       the runs of this workspace
onecrew runs show last             one run
onecrew runs events last --after 5 what happened after event 5, in order
onecrew agent pause last           suspend the agent and everything it started
onecrew agent resume last
onecrew agent interfere last       interrupt the current step
onecrew agent redirect last "use tabs"   end it and send a new instruction to the same session
onecrew agent stop last            end it and everything it started
onecrew agent audit last           who asked for each action, and what came of it
```

## Seeing and exporting a run

```
onecrew runs timeline last             the phases of the run, each with its tool calls
onecrew runs tool last 2               one tool call, and what was not recorded about it
onecrew runs export last               the run as an OpenTelemetry trace, printed
onecrew runs export last --out t.json  the same, written to a file
onecrew runs export last --endpoint http://localhost:4318   sent to your own collector
```

The export is one trace per run: the run is the root span, each phase is a child, and each tool call is an event on its phase. Nothing is sent unless you name an endpoint. Only what the agent's adapter reported is in it: when a tool ended, its output and its exit status are not recorded, so no tool has a duration. The `gen_ai.*` attribute names follow the OpenTelemetry conventions for generative AI, which are still marked Development, so a backend may rename them. This is for development-time agents, not a production monitoring service. It has been run against a local stand-in for a collector, not a real one.

## One record for the company

Runs are kept on the computer that made them. A company can also keep one line for each finished run with its other
records, in the company repository, so everyone who may read that repository sees the same account. It is off until you
turn it on, in **Settings** (Record of agent work) or with:

```
onecrew company settings set agent-work kept --as me
onecrew runs team --days 30     runs, hours, commits, checks and cost by person, agent and repository
onecrew runs share              add this repository's finished runs now; each is also added as it ends
```

In the browser it is on the **Spending** page, on a computer and, for owners and system administrators, on the company
server. A line says who, which repository, agent and model, when, whether the checks passed, tokens, cost when the agent
reports it, and the commits the person made meanwhile. It never holds a request, a command, output or an email address.
People are listed by name, never ranked.

A Claude Code session you start yourself is added when it ends, once the repository has the standards kit's hooks
(`onecrew upgrade` adds the new one). Commit and push the company repository to share the lines.

## What it cannot do

- A coding agent reads its request once. There is no way to type into it while it works, so `interfere` with text answers *unsupported*; use `redirect`.
- Pause and interrupt use the system's own process signals. On Windows they answer *unsupported* and the agent keeps running; `stop` still works.
- Pause, interrupt and stop were run on Linux. They have not been run on Windows or macOS.
- Apart from that one line for Claude Code, runs of agents opened through the agent's own screen, and agents reached over ACP, are not recorded.

In the terminal, the Work tab's Agent runs section and the Agents overview read the list again every two seconds while a run there has not ended, so you can watch its state change without typing.

The same commands work in the browser's terminal drawer (`onecrew ui`).
