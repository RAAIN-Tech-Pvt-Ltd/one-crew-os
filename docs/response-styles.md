# Response styles

Choose how coding agents answer you, from short to teaching, and switch from the terminal whenever you like.

Choose how coding agents answer you when they work in your project. Switch at any time.

| Style | You get | Usage |
| --- | --- | --- |
| `concise` | the result and what you need to act on it | usually less |
| `balanced` (default, recommended) | the agent answers as it normally does; onecrew adds nothing | the agent's default |
| `explain` | the result with the reasons, the main alternative and what to watch | more |
| `learn` | teaches while it builds: each step, the idea behind it, how to check it, and small parts you can try | the most |

Usage is relative: a style asks the agent to answer a certain way, and what that costs depends on the agent, the model
and the task. onecrew does not measure or promise a saving. A style changes how an agent reports, not what it checks or
what it is allowed to do.

## Switch

In any terminal, or at the `onecrew>` prompt without the word `onecrew`:

```
onecrew style                      see the choices and the current one
onecrew style concise              your choice for this repository
onecrew style concise --here       your choice for this folder and below
onecrew style concise --shared     the team's convention, in the settings file (add --here for a project)
onecrew style learn --everywhere   for all your repositories
onecrew style reset                drop that choice (with --here, --shared or --everywhere)
```

In the terminal, set
`ONECREW_STYLE=explain`; it wins over everything saved.

## Which choice applies

A team can set a convention: `--shared` writes `style` into the repository's or a project's settings file, which you
commit. Your own choices are saved on your computer and never in the repository. The folder closest to where you work
wins; at the same folder your choice beats the shared one; `--everywhere` applies only where nothing closer says
anything. `onecrew style` shows what applies and why.

## When agents hear it

| Where | When a switch applies |
| --- | --- |
| Claude Code, with the standards kit | from your next message; a new session gets it in its brief |
| Claude Code without the kit, opened with `onecrew agent start` | when you open it |
| Codex, Gemini CLI and other agents that read the project pointers | when they next start, or run `onecrew resume` |
| `onecrew dispatch`, `agent task`, `fleet fix` | on every task |

> Note: If you installed the standards kit before this feature, run `onecrew standards update` once, so Claude Code
> hears a switch between messages. `onecrew governance` tells you if that hook is missing.

> Unverified: the delivery is tested; no model has been asked to follow a style here.
