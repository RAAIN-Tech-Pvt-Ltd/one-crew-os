# Using any coding agent

OpenCode, Claude Code, Codex, Copilot, Qwen, Cline, Aider, Goose or any command, from one terminal.

OneCrew OS does not replace your coding agent. It opens the agent's own screen in your project folder, so every
feature of that agent works as usual, and tells it about your project.

## Open one

```
onecrew agent                          # which are installed
onecrew agent start opencode           # in the workspace folder
onecrew agent start claude web         # in the web project
onecrew agent start opencode -- --continue    # anything after -- goes to the agent
onecrew agent login cline              # its own sign-in
```

At the `onecrew` console the same commands work without the word `onecrew`. Quit the agent to come back.

## The built-in list

| Name | Agent | Install | Reads your `AGENTS.md` |
| --- | --- | --- | --- |
| `codex` | OpenAI Codex | `npm install -g @openai/codex` | yes |
| `claude` | Claude Code | `npm install -g @anthropic-ai/claude-code` | uses `.claude/rules` and `CLAUDE.md` |
| `opencode` | [OpenCode](https://opencode.ai/docs/) | `npm install -g opencode-ai` | [yes](https://opencode.ai/docs/rules/) |
| `copilot` | [GitHub Copilot CLI](https://github.com/github/copilot-cli) | `npm install -g @github/copilot` | [yes](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions) |
| `gemini` | Gemini CLI | `npm install -g @google/gemini-cli` | uses `GEMINI.md` |
| `qwen` | [Qwen Code](https://github.com/QwenLM/qwen-code) | `npm install -g @qwen-code/qwen-code` | yes |
| `cline` | [Cline](https://docs.cline.bot/cline-cli/overview) | `npm i -g cline` | not stated by its docs |
| `aider` | [Aider](https://aider.chat/docs/install.html) | `python -m pip install aider-install` | opened with `--read AGENTS.md` |
| `goose` | [Goose](https://github.com/aaif-goose/goose) | see its page | [yes](https://goose-docs.ai/docs/guides/context-engineering/using-goosehints) |
| `agy` | Antigravity CLI | see the [Gemini CLI notice](https://github.com/google-gemini/gemini-cli) | not checked |

The list is ordered by weekly package downloads measured on 2026-11-28; downloads count installs and updates, not
people. Free, Google AI Pro and Ultra accounts moved from Gemini CLI to Antigravity CLI on 2026-06-18, [according to the Gemini CLI project](https://github.com/google-gemini/gemini-cli#readme).

## Anything else

Any command on your PATH works: `onecrew agent start my-tool`. To keep it in the list:

```
onecrew agent add mytool --command my-tool --name "My Tool"
onecrew agent remove mytool
```

## Safety

- Entries are read only from your own data folder, never from a repository.
- Sign-in happens in the agent's own tool. OneCrew OS stores no key.
- On Windows, arguments that the command shell could treat as further commands are refused.

## Several at once

`onecrew fleet run` works on several items at once, each in its own worktree and branch, and
[a task can be handed over](#hand-a-task-to-an-agent-in-the-background) while you do something else. `dispatch` runs one-off
tasks, for Claude Code, Codex and Gemini only.

> Unverified: Opening agents is tested with a stand-in program. Of the real agents, only Claude Code is installed on the
> test machine, and it was not driven through this command by a test.

## Hand a task to an agent, in the background

Agents that speak the Agent Client Protocol (ACP) can take a task and work while you do something else:

```
onecrew agent task gemini "add a test for the checkout total"
onecrew agent task opencode --item W-3
onecrew deck
```

The task is a background job named `agent:<agent>-<id>`: its own panel in the deck, `logs`, `stop`, and it keeps
running when you close the window. With `--item`, the work item is claimed so two agents never take the same one,
the agent is given its notes, and it is released with a note when the agent ends; it is never marked done for you.
`--here` runs it in your terminal instead.

**Permission questions** appear in the task's output. Answer with `onecrew send agent:<name> 1`. A question nobody
answers in ten minutes is refused, as is anything unclear. onecrew offers agents no file or terminal access of its own;
they use their own tools under their own permissions.

| Agent | ACP mode |
| --- | --- |
| Gemini CLI | built in (`--acp`); onecrew completes the handshake with version 0.71.1 |
| OpenCode, Goose | `opencode acp`, `goose acp`, from their documentation; not run here |
| Claude Code, Codex | through an adapter from the registry |
| Your own | `onecrew agent add <id> --command <program> --acp "<arguments>"` |

### A second opinion

Another agent reads your changes and says what is wrong with them:

```
onecrew agent review                               # uncommitted work, or what this branch adds
onecrew agent review "the retry logic" --by codex  # who reviews, and what to look at
onecrew agent review --base origin/main
```

The reviewer is another installed agent than the one this workspace uses; if none can run, a fresh session of the same
one reviews and the report says so. An agent at its limit is passed over. Each starts in its read-only mode
(`claude --permission-mode plan`, `codex --sandbox read-only`, `gemini --approval-mode plan`), gets the diff as data,
and the working tree is compared before and after. Changes that hold something that looks like a secret are not sent.

The result is one agent's opinion, not a check: verify a finding before acting on it. A review uses your plan or key
like any other run, and sends the changed code to that agent's provider.

> Unverified: tested with a stand-in provider; no review has run on a signed-in model here.

## Compare agents on one item

Several agents can do the same work item, each on its own branch and worktree:

```
onecrew fleet compare W-3 --check "npm test"
onecrew fleet compare W-3 --agents claude,codex --setup "npm ci"
```

Without `--agents` it takes the providers of your accounts. The table shows for each: whether your check passed, commits,
files, lines and time, with the commands to read a diff and take one. No winner is picked and nothing is merged. Every
agent uses your plan or key, so a comparison of three costs about three runs. An agent follows its own permission
settings; one that may not edit files shows "no change", and its log says why.

> Unverified: tested with stand-in agents; no comparison has run on signed-in models here.

## The registry

```
onecrew agent registry claude
onecrew agent install claude-acp
```

The public ACP registry is read as a catalogue. `install` shows the exact command (an `npx` or `uvx` package pinned
to one version) and records it only after you say yes. Agents that ship only as a program to download are shown with
their address and checksum; you download them yourself.

> Unverified: no task has run against a signed-in model here. The protocol is exercised by a stand-in agent that
> crashes, floods, hangs and asks permission, and the Gemini CLI handshake was run for real.
