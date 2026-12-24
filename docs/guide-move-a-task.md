# Move a task between Claude Code and Codex

Stop in one coding agent and carry on in the other without telling it the story again, with onecrew or with two plain files.

Tested with onecrew 0.1.0 on 2026-12-24, on Windows. The commands were run with stand-ins for the two agents, so what a
real agent answers is not part of the test.

You start a fix in Claude Code, and then want Codex to finish it. Codex has not seen the chat, so you explain everything
again. This guide puts what matters in the repository, where both can read it.

## Why the story gets lost

- A Claude Code session is saved on your computer and tied to a folder ([Claude Code sessions](https://code.claude.com/docs/en/sessions), read 2026-12-23). Codex does not read it.
- Developers name this as a problem of its own: every transcript stays in the session that made it ([one tool maker's account](https://dev.to/stravukarl/what-actually-breaks-when-you-run-5-claude-code-agents-in-parallel-1lbd), read 2026-12-23).
- Both do read a file in the repository. Codex reads `AGENTS.md` once, when it starts ([Codex instructions](https://learn.chatgpt.com/docs/agent-configuration/agents-md), read 2026-12-23). Claude Code reads `CLAUDE.md`, and from version 2.1.277 it reads `AGENTS.md` when there is no `CLAUDE.md` ([Claude Code memory](https://code.claude.com/docs/en/memory), read 2026-12-23).

So a short file beats a long chat.

## Get the example

The example is a shop with an `api` and a `web` project, and one test that fails on purpose. It is in the `examples` folder
of the onecrew repository. Copy it and make it a repository of its own.

```sh
cp -r onecrew-os/examples/shop shop
cd shop
git init
git add .
git commit -m "Start"
```

Look at what it runs. This needs no setup and writes nothing.

```sh
onecrew look
```

Then run its tests. One fails, and that is the task.

```sh fails
onecrew tests --all
```

## With onecrew

Add the small rule set. It writes `AGENTS.md`, `CLAUDE.md` and `GEMINI.md`, which tell each agent to read the last handoff
before it starts. `onecrew setup` does the same with questions.

```sh
onecrew standards install --preset minimal --yes
```

Write the task down, take it, and open Claude Code.

```sh
onecrew work add "api: a discount of 10 percent takes off 10 cents"
onecrew work start
onecrew agent start claude
```

When you want to stop, say what was found and what comes next. The agent can run this itself.

```sh
onecrew pause --summary "The mistake is in total() in api/price.mjs. Not fixed yet." --next "Fix total(), then run the api tests"
```

`pause` measures the branch, the last commit and the files not committed yet. It writes them to `.todo/handoff.md`, apart
from what you said. Now open Codex. This is what it reads first:

```sh
onecrew resume
onecrew agent start codex
```

Ask it to carry on. When it says it is done, run the tests yourself.

```sh
onecrew tests
```

Going back is the same step in the other direction. The next session starts from the new handoff.

```sh
onecrew pause --summary "total() takes a percentage off now, and the api tests pass." --next "Read the change and commit it"
onecrew agent start claude
onecrew work done
```

## Without onecrew

You need one file for the rules and one for the state of the work.

1. Put your rules in `AGENTS.md`. If you keep a `CLAUDE.md` as well, let its first line be `@AGENTS.md`, which includes the other file.
2. Before you leave an agent, ask it: "Write HANDOFF.md: what you found, what you changed, what is left, and what you tried that did not work."
3. Commit it with the work, or leave it uncommitted if it is only for you.
4. Start the other agent with: "Read HANDOFF.md and compare it with git status before you do anything."

```sh
git status --short
git diff --stat
codex "Read HANDOFF.md and compare it with git status before you do anything."
```

To return to a chat you had with the same agent, you need no file. Each one opens its own last session in this folder.

```sh
claude --continue
codex resume --last
```

What you give up: nobody checks that `HANDOFF.md` is true. An agent can write that the tests pass when they do not, so
compare it with `git status` and run the tests.

## What to know

- A handoff holds what was decided, not how. Keep it to a few lines.
- Never put a password or a key in it. onecrew refuses one; a file you write by hand does not.
- One task, one agent at a time. Two agents in one folder change the same files. See
  [Run agents on several repositories on Windows](guide-several-repositories-on-windows.md) for working side by side.

More about how it works: [Session handoff and what's next](session-continuity.md).
