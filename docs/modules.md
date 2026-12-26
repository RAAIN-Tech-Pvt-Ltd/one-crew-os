# Modules

The modules that come with onecrew, how to add one that someone else wrote, and how to write your own.

A module adds commands of its own to onecrew. Eight parts of the product are built this way, and you can add more.

## Built in

These come with onecrew. They are free and need no sign-in, except where a row says so.

| Module | What it does | Start with |
| --- | --- | --- |
| `verify` | Runs your gates, notices weakened tests, records the evidence and ties your approval to the exact change | `onecrew verify run` |
| `fleet` | Several agents at once, each in its own worktree and branch, or the same task by several agents side by side | `onecrew fleet run --ready 2` |
| `budget` | Spending limits that stop an agent when they are reached | `onecrew budget set month 50` |
| `reports` | A page or PDF of what was done and proven, for a client or a manager. It names OneCrew OS only with `--credit`. Share links need a onecrew account | `onecrew reports build --out report.html` |
| `integrations` | Linear and Jira issues into the work map; evidence to GitHub pull requests and Slack | `onecrew integrations status` |
| `founder` | Runway and break-even, data room readiness, investor and launch packs, playbooks | `onecrew founder readiness <product>` |
| `sync` | A repository's work map, handoffs and settings on all your machines, encrypted. Needs a onecrew account | `onecrew sync push` |

`onecrew <module>` lists a module's commands, and `onecrew modules` lists every module on this computer.

## Add a module someone else wrote

A module runs with your rights: it can read and change what you can. So onecrew loads one only when it is signed by a
publisher you chose to trust.

1. Get the publisher's `publisher.json` from a place you believe is theirs, and trust it: `onecrew modules trust publisher.json`.
2. Look at the module: `onecrew modules add <folder>`. This shows who signed it, the commands it adds, and the files,
   hosts and programs it says it uses. Nothing is added yet.
3. If you agree, add it: `onecrew modules add <folder> --yes`.

The list of files, hosts and programs is the publisher's statement. onecrew shows it and does not enforce it. What
onecrew does enforce: a file changed after signing stops the module, it can add only the commands it declared, it cannot
take the name of a built-in module, and it never sees your onecrew account.

To stop: `onecrew modules remove <id>` removes the module, and `onecrew modules untrust <publisher>` stops every module
from that publisher.

## Write your own

A module is a folder with a manifest, `onecrew-module.json`, and one JavaScript file that exports `activate`. Start from
the example in `examples/word-count` in the public repository. These commands copy it, make your keys, sign it, and run it here as
someone else would:

```
cp -r examples/word-count my-module
onecrew modules keygen "Your Name" --out keys
onecrew modules sign my-module --key keys/publisher.key
onecrew modules trust keys/publisher.json
onecrew modules add my-module
onecrew modules add my-module --yes
onecrew word-count count
```

| In the manifest | What it means |
| --- | --- |
| `id` | Lowercase; also the name people type: `onecrew <id> <command>` |
| `version` | Your version, for example `1.0.0` |
| `engine` | The onecrew versions it works with, for example `>=0.1.0` |
| `main` | The one file onecrew loads. It may import Node's own modules and nothing else, so bundle any library into it |
| `commands` | Each command with a short summary. onecrew refuses any other |
| `permissions` | The files, hosts and programs it uses. State them fully: people decide by this list |
| `files` | Filled in by `onecrew modules sign` |

`activate(ctx)` adds commands with `ctx.addCommand({ name, summary, run(args) })`; `run` returns the exit code. `ctx.dir`
is the module's own folder, for data files it ships with. Sign again after every change.

Keep `publisher.key` private and out of the repository: whoever has it can sign as you. Give people `publisher.json`, and
show its id where they can compare it.
