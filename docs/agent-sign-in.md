# Agent sign-in

Claude Code, Gemini CLI and OpenAI Codex (ChatGPT) on your own accounts. Setup records the choice; accounts, usage windows, dispatch and the ledger are on the agent accounts page.

> Built (first version): `onecrew account`, `onecrew capacity`, `onecrew dispatch`, `onecrew queue` and `onecrew usage` run each provider's own command-line agent on your accounts; see [Agent accounts, limits and usage](agent-accounts-and-usage.md). Several agents at once, and proof of what they did, are the `fleet` and `verify` [modules](modules.md). Nothing in this page is needed to use the rest of onecrew.

For OpenCode, Copilot, Qwen, Cline, Aider, Goose and others, see [using any coding agent](agent-tools.md).

## Supported agents

| Agent | Command | Signs in with | API key variable | Reads |
| --- | --- | --- | --- | --- |
| Claude Code | `claude` | your Anthropic account (Claude subscription): `onecrew agent login claude` runs `claude auth login` | `ANTHROPIC_API_KEY` | `CLAUDE.md` |
| Gemini CLI | `gemini` | a Gemini Code Assist Standard or Enterprise licence, or a paid API key. Free, Google AI Pro and Ultra accounts [moved to Antigravity CLI](https://github.com/google-gemini/gemini-cli#readme) (`agy`) on 2026-06-18 | `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) | `GEMINI.md` |
| OpenAI Codex | `codex` | your ChatGPT plan, with `codex login` | `OPENAI_API_KEY` | `AGENTS.md` |

All three are equal in onecrew: setup offers each, `onecrew agent` detects each, `onecrew account` and `onecrew dispatch` run each, and
the [standards kit](standards-kit.md) writes the instruction file each one reads. The vendor's own documentation is the
source of truth for installing and signing in, because those steps change:
[Claude Code](https://code.claude.com/docs/en/overview), [Gemini CLI](https://github.com/google-gemini/gemini-cli),
[Codex CLI](https://developers.openai.com/codex/cli).

## The principle

onecrew never provides, pools, proxies or resells model access. Every agent runs **on your account**, through the vendor's
own unmodified command-line tool:

| Option | You do | onecrew does |
| --- | --- | --- |
| **The agent's own login** (`cli`) | Sign in inside the vendor's CLI, as its documentation describes | Starts that CLI as you. Your credentials stay where the CLI keeps them |
| **Your own API key** (`apikey`) | Put the key in the vendor's variable (table above), from your shell or secret manager | Checks only whether the variable is set, never its value. It stores no key |
| **Decide later** (`later`, default) | Nothing | Nothing |

## Choosing the agent

Step 8 of [Guided setup](setup.md) shows which of the three are installed, asks which one this workspace uses and how
it signs in, and stores only that choice. Change it any time:

```
onecrew agent                          # installed?, version, key variable set?, which file each reads
onecrew agent use gemini cli           # or: claude, codex (also chatgpt, openai); cli, apikey or later
onecrew config set agent codex:apikey  # the same, as a setting
```

A key, a token or anything else is refused. A bare `cli`, `apikey` or `later` keeps the chosen agent. If you installed a
CLI under another name, set `ONECREW_AGENT_CLAUDE_COMMAND`, `ONECREW_AGENT_GEMINI_COMMAND` or `ONECREW_AGENT_CODEX_COMMAND`.

To sign in, or to use several accounts of the same provider, see
[Agent accounts, limits and usage](agent-accounts-and-usage.md): `onecrew account add <id> --provider claude|gemini|codex`,
then `onecrew account login <id>` hands the terminal to that vendor's own sign-in. `onecrew account add <provider> --here` uses the sign-in already on your computer. Nothing found there is used until you add it.

## Who did the work

Work-map claims and handoffs record which agent acted. Claude Code and Gemini CLI are recognized from the variable each
sets for the commands it runs. Codex sets no documented one, so the generated `AGENTS.md` asks it to set `ONECREW_AGENT=codex`.

## Safety around keys

- A key or token pasted into a note, handoff, change record or commit message is **refused** with a message, because those files are committed.
- The built-in secret check looks for private keys, cloud and GitHub tokens and Anthropic, OpenAI, Slack and Google API key patterns in changed files.
- Reading `.env` files, key files and credentials is denied to agents by the settings onecrew generates.

> Unverified: onecrew is tested against stand-in `claude`, `gemini` and `codex` commands, not the real ones. Whether each
> vendor's terms allow a third-party tool to start its CLI on your behalf is being confirmed from the published terms; until
> then onecrew only ever uses your own account. The Claude Code agent hooks are Claude-only; for Gemini and Codex the same
> checks run through the git hooks and CI of the standards kit.
