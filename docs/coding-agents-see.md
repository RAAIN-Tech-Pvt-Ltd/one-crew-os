# What coding agents see

How Claude Code, Codex and Gemini CLI learn what OneCrew OS added to your project.

Installing rules and hooks is useless if the agent working in the project does not know they are there. Setup therefore
writes:

| File | Who reads it |
| --- | --- |
| `.onecrew/README.md` | the list of every file added, whose each one is, and the commands |
| `.claude/rules/onecrew.md` | Claude Code, which loads it at the start of every session; your `CLAUDE.md` is not touched |
| a marked block in `AGENTS.md` | Codex |
| a marked block in `GEMINI.md` | Gemini CLI |

Only the text between `<!-- onecrew:begin -->` and `<!-- onecrew:end -->` is ever rewritten.

## Check it

```
onecrew doctor     # fails if an agent is not told
onecrew files      # what was added to this project
```

In Claude Code, `/memory` lists what a session actually loaded.

If you already have hooks of your own, setup offers to add one beside them that tells a new session where the work
stands. Turn the pointers off with `onecrew standards set agentPointers false`.

**Commit these files.** An agent on another machine, or in the cloud, only sees what is in the repository.

> Unverified: These files are checked by automated tests. That each vendor's agent follows them has not been measured.
