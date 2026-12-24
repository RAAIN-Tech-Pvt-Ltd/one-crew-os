# Agent accounts, limits and usage

Several agent accounts, usage windows, work that continues when a limit stops it, model choice, and a usage ledger with reports.

> Built (first version): the commands below work against the provider's own command-line agent and are covered by automated tests with a fake provider. The Claude Code argument form was checked against its documentation, and the Codex and Gemini forms against the help printed by codex-cli 0.179.0 and gemini 0.74.1. No test has run against a live provider account yet, and the wording of each provider's limit messages is unverified.

## What onecrew does and does not do

onecrew starts the **unmodified provider command** (for example `claude`) in **your own sign-in folder** for each account. It never reads, stores, copies or forwards a login or token, never pools accounts between people and never resells access. Anthropic's terms allow signing in to the unmodified Claude Code binary with your own subscription and bar third parties from routing subscription credentials. Terms change: read the provider's current terms before relying on any automation.

## Accounts

You choose which accounts onecrew uses. A sign-in that is already on your computer is offered, and used only once you
pick it: in setup, with **+ Add account** on the Agents tab, or with a command.

```
onecrew account add claude --here  # use the sign-in already on this computer
onecrew account discover           # add every sign-in found here, including folders such as ~/.claude-work
onecrew account list               # yours, and what is signed in here but not used
onecrew account default work       # opens first on the Agents tab, and ask <text> goes to it
onecrew account remove claude      # stop using it; the program's own sign-in stays
```

`agent start claude` opens the program you name, with the sign-in it has.

Discovery looks at which commands are installed and which files exist; it opens nothing in a sign-in folder. A folder
counts only when it holds that agent's sign-in files. An API key variable that is set is reported, not added, because a
key is billed per use.

To add another account:

```
onecrew account add work --provider claude --plan "Max 5x"     # gets its own folder
onecrew account login work                                     # the provider's own sign-in, in that folder
onecrew account add api --provider claude --key-env ANTHROPIC_API_KEY
```

`--login <folder>` uses a folder you choose. A value that looks like a key is refused. Claude uses `CLAUDE_CONFIG_DIR`,
Codex uses `CODEX_HOME` and Gemini CLI uses `GEMINI_CLI_HOME` to select a folder. Gemini CLI treats that folder as a home,
so its sign-in files sit under `.gemini/` inside it (`.gemini/oauth_creds.json` and `.gemini/google_accounts.json`).

For a key account, onecrew hands the value of your variable to the provider command under the name it reads
(`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`); where the variable is not set, the account is skipped and the
reason is shown. For a sign-in folder account it removes those variables, so the work is not billed to a key you happen
to have set.

> Note: With more than one account of a provider, onecrew moves work between them. Use only your own accounts, and
> check the provider's current terms: they may not allow switching accounts to get around a limit. To keep one account
> out of the choice, use `onecrew account disable <id>`.

## What each agent can do

onecrew does not assume the agents are equal. `onecrew capabilities [claude|codex|gemini]` prints, for each operation,
one of three states:

- **confirmed**: onecrew does it, and a test in the repository proves it (named in the last column).
- **advisory**: onecrew attempts it, but nothing proves the provider honors it. A warning is shown.
- **unsupported**: onecrew does not do it with this agent. It says so and stops instead of guessing.

| Agent | Operation | State | Proof or reason |
| --- | --- | --- | --- |
| claude | resume | confirmed | --resume <id>, checked against its documentation (`test/agentops.test.ts`) |
| claude | cancel | advisory | the process is ended; the provider is not asked to stop cleanly, and only ACP agents are (test/acp.test.ts) |
| claude | liveMessages | unsupported | the prompt goes in once on standard input; there is no channel into a turn that has started |
| claude | usage | confirmed | tokens and cost are read from the json result (`test/agentops.test.ts`) |
| claude | subagents | confirmed | sub-agent steps are marked in the stream and listed in the pane (`test/agentpane.test.ts`) |
| claude | pause | unsupported | no pause is implemented for any provider |
| claude | redirect | unsupported | a turn cannot be changed once started; cancel it and start another |
| claude | configHome | confirmed | CLAUDE_CONFIG_DIR is set for the account (`test/capacity.test.ts`) |
| claude | modelSwitch | confirmed | claude -p --resume <id> --model <name>, Claude Code 2.1.357, checked 2026-12-23 (`scripts/agents/model-switch.mjs`) |
| codex | resume | confirmed | exec resume <id>, checked against codex-cli 0.179.0 help (`test/provider-flags.test.ts`) |
| codex | cancel | advisory | the process is ended; the provider is not asked to stop cleanly, and only ACP agents are (test/acp.test.ts) |
| codex | liveMessages | unsupported | the prompt goes in once on standard input; there is no channel into a turn that has started |
| codex | usage | unsupported | onecrew does not read usage from its output |
| codex | subagents | unsupported | onecrew does not recognize sub-agent steps in its output |
| codex | pause | unsupported | no pause is implemented for any provider |
| codex | redirect | unsupported | a turn cannot be changed once started; cancel it and start another |
| codex | configHome | confirmed | CODEX_HOME is set for the account (`test/capacity.test.ts`) |
| codex | modelSwitch | confirmed | codex exec resume <id> --model <name>, codex-cli 0.180.0, checked 2026-12-23 (`scripts/agents/model-switch.mjs`) |
| gemini | resume | confirmed | --resume <id>, checked against gemini 0.74.1 help (`test/provider-flags.test.ts`) |
| gemini | cancel | advisory | the process is ended; the provider is not asked to stop cleanly, and only ACP agents are (test/acp.test.ts) |
| gemini | liveMessages | unsupported | the prompt goes in once on standard input; there is no channel into a turn that has started |
| gemini | usage | unsupported | onecrew does not read usage from its output |
| gemini | subagents | unsupported | onecrew does not recognize sub-agent steps in its output |
| gemini | pause | unsupported | no pause is implemented for any provider |
| gemini | redirect | unsupported | a turn cannot be changed once started; cancel it and start another |
| gemini | configHome | confirmed | GEMINI_CLI_HOME is set for the account (`test/multi-accounts.test.ts`) |
| gemini | modelSwitch | confirmed | gemini --resume <id> --model <name>, gemini 0.74.1, checked 2026-12-23 (`scripts/agents/model-switch.mjs`) |
| opencode | resume | confirmed | run --session <id> in the pane (`test/multi-accounts.test.ts`) |
| opencode | cancel | advisory | the process is ended; the provider is not asked to stop cleanly, and only ACP agents are (test/acp.test.ts) |
| opencode | liveMessages | unsupported | the prompt goes in once on standard input; there is no channel into a turn that has started |
| opencode | usage | confirmed | tokens and cost are read from its step results in the pane (`test/multi-accounts.test.ts`) |
| opencode | subagents | unsupported | onecrew does not recognize sub-agent steps in its output |
| opencode | pause | unsupported | no pause is implemented for any provider |
| opencode | redirect | unsupported | a turn cannot be changed once started; cancel it and start another |
| opencode | configHome | confirmed | XDG_DATA_HOME and XDG_STATE_HOME are set for the account (`test/multi-accounts.test.ts`) |

`onecrew account verify <account>` also compares an installed agent's version with the version its recorded arguments were checked
against. No version is recorded yet (**missing**), so no agent can report a version mismatch today.

## Which account runs

You normally do not choose. `dispatch`, `agent start` and `agent task` take the account of that agent's provider that
has room, spending first the window that resets soonest. A key runs only when no signed-in account has room.

```
onecrew agent start claude                  # the account with room
onecrew agent start claude --account work   # this one
onecrew agent start claude --account none   # your shell as it is
```

When every account of a provider is at its limit, `agent start` says so, names another agent that has room, and opens
anyway; `agent task` does not start. onecrew knows how full an account is only from the readings below and from limit
messages during `dispatch`; with no reading, it treats the account as free.

An interactive screen or a background task stays on the account it started with. Moving unfinished work to another
account when a limit stops it is what `dispatch` does.

## Usage windows

```
onecrew capacity install-statusline work    # one-time; keeps a backup of settings.json
onecrew capacity                            # session and weekly windows, time to reset, which account is next
```

Claude Code gives a status line command its `rate_limits` (percent used and reset time of the five-hour and seven-day windows, only after the first response of a window). The installed command, `onecrew capacity record <account>`, saves them. onecrew labels a window **provider** when it comes from this data and **estimated** otherwise, and says "not started" for a window whose reset time has passed.

The five-hour window opens with your first use. An unused window gives you nothing and idle time cannot be saved, which is why onecrew spends the capacity that expires first and keeps a reserve (95 percent by default).

## Work that continues

```
onecrew dispatch "Add the retry policy to the client" --task T-12 --project demo --files 4
onecrew dispatch "..." --provider codex       # only this provider's accounts, also after a limit
```

onecrew picks the account, picks the model, runs the provider's command with your prompt on standard input and records the usage. When a limit stops the run, onecrew builds a handoff packet from measured facts (branch, changed files, recorded checks, the work item) and continues in the same folder:

- the same account if its window is open again and the provider session can be resumed;
- another account of the same provider, or another provider;
- otherwise it queues the work for the earliest reset and tells you when.

A failure that is not a known limit stops and asks you. A run continues at most three times by default. The packet marks earlier notes as untrusted and is refused if it contains something that looks like a secret.

## A check that decides

```
onecrew dispatch "Fix the failing tests" --verify "npm test"
```

After the agent finishes, onecrew runs your command. If it fails, the model escalates one tier, the failure output goes back as data, and the agent tries again, at most twice more. A check is never weakened to pass, and a run that still fails is reported with the command.

## Work waiting for a time or a reset

```
onecrew queue add "Run the migration review" --on-reset work --account auto
onecrew queue add "Nightly refactor pass" --at 2026-11-28T09:00:00+05:45
onecrew queue watch          # runs due work; keep it running
onecrew queue install-hint   # cron / Task Scheduler line to run `onecrew queue tick` every minute
```

## Opening a window on purpose

Off by default, and never started by any command above. Starting a window with a throwaway prompt is scripted use of your plan whose acceptability depends on the provider's terms, so it needs your explicit opt-in for each account:

```
onecrew capacity warmup enable work --i-have-read-the-provider-terms --from 9 --to 18
onecrew capacity warmup status
onecrew capacity warmup run        # one pass; `onecrew queue watch` also runs it
onecrew capacity warmup disable [account]
```

When on, onecrew opens a window at most once per five hours, on working days, from the planned start (chosen so resets land inside your day) until the end of the day, only when no window is open. It sends one short prompt to the cheapest model of that account and writes each start to an audit file (`audit.jsonl` in onecrew's data folder). Prefer queued real work: it uses the same capacity for something you need.

## Continue somewhere else

```
onecrew packet "Finish the retry policy" --task T-12 --out handoff.md
```

Writes the same handoff packet from git facts. Add `--cloud claude` to print the steps for a cloud session (flag names there change between versions and were not verified). Commit and push the branch, then start a session on another machine or a cloud session with the file as its first message. The branch and the packet carry the state; a provider conversation cannot be moved between accounts or providers.

## Model choice

A strong model to analyze and plan, a faster one to build. For each kind of work you give an ordered list of models,
across every agent you are signed in to, and the first one that can run does the work.

```
onecrew models                                            the order for each kind of work, and why
onecrew models preset balanced                            or quality, or saver, for every signed-in agent
onecrew models preset saver codex claude                  for these agents, in this order
onecrew models prefer plan claude:opus:high,codex:heavy   Claude's opus to plan, else Codex's largest model
onecrew models prefer review claude:opus --shared         the team's list, in .onecrew/standards.json
onecrew models reset [kind]
```

A route is `agent:model:effort@account`, and every part is optional:

| Part | What it takes |
| --- | --- |
| agent | `claude`, `codex`, `gemini`, `opencode`, or `any` for whichever signed-in account has room |
| model | A name the agent accepts, or a size: `light`, `standard` or `heavy`. A size keeps working when an agent renames its models. |
| effort | `low`, `medium` or `high`. Claude Code and Codex take it; for the others it is left out. |
| account | One of your accounts, such as `@work` |

A route is passed over when your company forbids the agent for the repository, nobody is signed in to it, its accounts
are at their limits, the trust filter refuses the model, or the model cannot hold the conversation. The run says which
were passed over and why. When none can run, the first account with room does the work.

| Kind | Used by | `balanced` |
| --- | --- | --- |
| plan | analysis and planning steps of workflows, `dispatch --kind plan` | heavy, high effort |
| implement, refactor, test | steps and tasks that change code | standard, medium |
| review | `agent review`, review steps | heavy, medium |
| fix | `dispatch --kind fix` | standard, medium |
| research | investigation and comparison | standard, medium |
| docs, chat, trivial | documentation, questions and chores | light, low |
| content | posts for the public | standard |
| session | `agent start` | Claude Code's `opusplan`, its own mode that plans with opus and builds with sonnet; the others keep their own default |

A kind with no list of its own follows a wider one: `refactor` and `test` follow `implement`, `chat` follows
`research`, and `trivial` and `content` follow `docs`. `onecrew setup` asks for a preset for each assistant you choose.

`onecrew models` (also `onecrew config models`) is the model screen. For every kind it shows the routes in their order,
the model each one means today with its cost tier (low, medium, high), where the list comes from (yours, the project's,
or automatic routing and its first reason), and a warning when a model's context window is smaller than the work usually
reads. Those context figures are an assumption (plan 60,000 tokens, implement 60,000, review 80,000, fix 40,000, docs
30,000, research 120,000), not measured values. It also asks a local Ollama server on `127.0.0.1:11434` what it has. Use
such a model through OpenCode, once OpenCode is set up for that server: `onecrew models prefer docs opencode:ollama/<model>`.
`--json` gives the same rows.

The web app's Models page (`onecrew deck --web`, then Models) shows the same lists with where each came from, and
changes them: a preset for every kind, one kind at a time, the session mode, the free-model filter and the limits by
phase. Changing the project's shared list there asks you to confirm first.

Work marked sensitive (`onecrew work sensitive <id>`, or `sensitive` in the project's settings) runs only on a route to
a local model, and is refused when there is none.

### See it before it runs

```
onecrew models explain "Plan the move to gRPC"     its kind, the model it would use, and the routes passed over
onecrew models explain "add teams" --staged        the plan, implement and review stages
onecrew models explain --item W-12                 a work item, after the open items it depends on
```

It starts no agent and asks no model. `--json` gives the same answer for a program to read.

### The kind of each request

Every dispatched task, every stage of an automation and every request in the deck gets a kind of work, and the run
records it with what decided it and how sure that is (`onecrew runs show last`). The first of these that answers wins:

1. You: `/kind review` in the deck for the next request, or `--kind` with `dispatch`.
2. The work: the stage being run, the labels of the work item named with `--task` (a bug is `fix`), or the role.
3. The words of the request: "plan the move", "write tests for", "why is", or a request that names only documents.
4. A small model, only if you turn it on with `onecrew models kinds on`. It reads under 1,000 tokens.
5. Otherwise `implement`, marked as not sure.

`onecrew models kinds` lists the kinds: plan, implement, refactor, test, fix, review, docs, research, chat, content (posts for the
public) and trivial.

### In the deck

A session in the deck follows the same lists. Before each request its kind is read, and the request runs on the model
your list gives it, in the same conversation. One line says so when the model changes, and nothing is said while it stays.

- `/model <name>` keeps the session on one model until `/model auto`. `/model default` keeps it on the account's own.
- The model changes only for a kind the last two requests were not, for the same kind twice in a row, or for `/kind`.
- A conversation is never moved to a model that cannot hold it, and a request whose kind is not sure changes nothing.
- Without a list the session keeps the model its account starts with.

When the first route that can run is on another agent, the task is handed over and the result comes back into the same
session: the answer, the files it changed and the checks it ran. A linked session does it in the same folder while the
first one waits, and both name each other on the status page.

| Mode | What happens |
| --- | --- |
| `ask` | You see what the other agent would be given, and `yes` hands it over. `no` does the task here. This is the default. |
| `auto` | It is handed over and comes back without asking |
| `pinned` | Every task stays on this agent and its model |

Set it for one session with `/mode`, or for all with `onecrew models mode`. `/handover codex <task>` hands a task over
whatever the mode. A task whose packet would hold something that looks like a secret is not handed over.

### Sub-agents

`onecrew models prefer agent:explorer claude:light:low` gives one sub-agent its own model, by its name. Claude Code gets
it in that sub-agent's definition for each run started through OneCrew, and the definition file is not changed. A
sub-agent with no list runs on the model of the session that started it. Codex, Gemini and OpenCode take no model for a
sub-agent, so theirs always do. `onecrew runs timeline` says which model each one ran on, and why.

### Which one wins

`--model` or `--account` on the command, your list, the project's (closest folder first), then automatic
routing from measured signals (task kind, files, context size, risk, ambiguity, failed checks, how full the window is).
A company rule that forbids an agent holds over all of them. A failed `--verify` check escalates past any list. `onecrew route` shows the automatic choice and its reasons.

A preset names sizes of model, and each agent's model of a size is in the catalog (`models.json` in your agent data
folder), read from that agent's own documentation. It is not a claim about quality, and what a preset saves or costs
depends on your plan. OpenCode has no fixed models, so a size means its own default until you add entries for it.

## What your agent work did

```
onecrew usage kpi [--days 30]        finished, finished first time, sent back by a check, limits, time, tokens, cost, by phase
onecrew usage audit [--days 7]       every run: phase, account, model, outcome, check failures, time
onecrew usage report --by phase,model
onecrew usage dashboard              the same usage in a local web page
```

Every figure comes from onecrew's own records of runs through `dispatch` and workflows, and from usage you import. A
figure with nothing behind it reads `missing`; cost is shown only where the provider reported it or you gave prices.
Work in an agent's own screen is not counted unless its transcript or telemetry is imported.

## Spending limits

```
onecrew usage budget --day 5 --task 2
onecrew usage budget --run 1 --run-minutes 30 --warn 80
onecrew usage budget --run-tool-calls 60
onecrew usage budget --day none
```

A dispatch stops before it starts when the day's or the task's reported plus estimated cost reaches the limit. A day is a **UTC day**: the daily budget resets at 00:00 UTC, matching how the usage ledger partitions records, so a person in another time zone sees the boundary at their own local time. A single run, with every continuation and retry it makes, can also be limited by its own spend (`--run`) and its own minutes (`--run-minutes`). The check happens before each attempt, so one attempt that is already running is not cut off; the run stops with the figures and the command to change the limit. A warning is printed and recorded in the run's decisions when a limit is 80% used (`--warn` changes the point). Retries count against the run's spend and time, and the phase retry cap limits how many there are. Unpriced usage cannot be limited. A tool-call limit (`--run-tool-calls`) holds a session turn in the Agents tab and a background agent task: each call counts, a sub-agent's too, a warning is printed at the same point, and the call past the limit ends the turn at once and records why. A dispatched task (`onecrew dispatch`) is not held to it, because its provider's result does not report tool calls.

## Outcomes, phase limits and suggestions

```
onecrew usage outcomes [--days 30]                 what each model did on each kind of work
onecrew usage phase-budget implement --retries 1   failed checks a run may retry before it stops and asks
onecrew usage phase-budget plan --max-tier standard   the dearest tier the phase may use without asking
```

Every run records its kind, model, tier, failed checks and time. `outcomes` shows runs, clean runs (finished with no failed check and no move to another account), retried and failed runs, the pass rate, the model's relative cost and the median time. Cost is relative, the catalog's ordering, not money.

A phase limit is checked while the run goes: past the retry cap, or when the run needs a dearer tier than the cap, it stops and says how to raise the limit. Without a retry cap a run retries twice.

A suggestion appears only when a cheaper tier has finished at least 10 runs of that kind cleanly in the period, while most of that work still runs on a dearer tier. The report names it; it never changes a setting.

## Usage ledger and reports

```
onecrew usage import claude ~/.claude/projects/<project>/<session>.jsonl --task T-12
onecrew usage report --by provider,model
onecrew usage report --by task,account --bucket week
onecrew usage report --html usage.html
onecrew usage dashboard                      # http://127.0.0.1:7433, this machine only
onecrew usage otel                           # receives Claude Code telemetry on 127.0.0.1:4318 (OTLP JSON logs)
```

The live dash also shows one line per account: percent used, time to reset and the next account to use.

You can break usage down by provider, model, account, project, task, session and user. Cost is shown as **reported**, **estimated** or **unpriced** and the three are never added together. The ledger holds counts and ids, never prompts or answers.

## Where the ledger lives

Local by default. Add a place to copy it to; each machine writes its own files, so merging never conflicts and nothing is ever deleted:

```
onecrew usage storage add drive folder "~/Google Drive/crew"     # Google Drive, OneDrive, Dropbox desktop folders, a NAS, a git repository
onecrew usage storage add vault rclone gdrive:onecrew/usage         # needs rclone; SFTP, WebDAV and S3 work the same way
onecrew usage sync push
onecrew usage sync pull
```

For private storage use an rclone `crypt` remote.

## When a run fails

A failed step is described in one shape: what failed, where, why (only when the output says so), the command, the end of the output with credentials removed, whether trying again is safe, the recovery, and whether a person is needed. The class is one of model, tool, shell, environment, network, permission, test-failure, validation, timeout or resource.

A run never loops. It stops, with the explanation, when:

- the failure needs a person: a missing program, a permission, a full disk, a signed-out account, invalid input;
- the same error happens twice in a row on the same model and account (a stronger model on the same error is a new attempt);
- the retry limit is reached (the phase retry cap, or two escalations by default);
- the failed step is destructive and no one has assessed it as safe to repeat.

Today the runner applies this to a failing quality check (`--verify`); the report is on the failed result and printed in the decisions. Provider limits keep their own handling (wait, switch account, continue). Not done yet: the same report for provider and tool errors, a time limit that produces a timeout report, and marking a step as destructive from the caller.

## How reliable the runs are

`onecrew reliability` measures runs from counts and categories only. It never stores prompts, output or file contents, and nothing in it is sent anywhere or used for training. The file is `reliability.jsonl` in the agent operations folder, on this computer.

Every finished `dispatch` and scheduled agent job writes its own signal: whether it completed, whether its checks passed, how many retries the checks needed, and the failure's category when it stopped. The `record` command below adds a signal by hand for anything else.

```bash
onecrew reliability record run-42 --failed --tool-calls 12 --tool-failures 3 --retries 2 --repeated 1 --failure "tests:2 failing"
onecrew reliability            # completion, checks passed, regressions, tool calls ok, retries, interventions, cost per success
onecrew reliability weekly     # the same per week, to show a trend
onecrew reliability roles      # each role assistant: runs finished, what you turned down, cost
onecrew reliability cases      # failures seen in two or more runs, as evaluation cases, each open or quiet
```

A rate with nothing to divide by reads `no data`, not 0% or 100%. A run with no checks is not counted as a pass. Impossible numbers (more failed tool calls than calls) are refused.

The task runner writes a signal for each task it finishes, with counts and a failure category only. `onecrew reliability record` adds one by hand. A case is quiet after three successful runs in a row since it was last seen. It is not replayed against an agent, so quiet does not mean fixed.
