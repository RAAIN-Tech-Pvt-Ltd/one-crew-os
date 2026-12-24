# One engine, many clients

How the terminal and the local web share one engine, and why.

onecrew is built as an **engine** with **clients**, so a feature is written once and appears everywhere. The terminal you use today is the first interface, and the local web interface is the second. There is no desktop app, mobile app, editor extension or SDK. See [what is available and planned](clients-and-integrations.md).

```
   terminal (today)               local web (available)   
          \                         |                            /
           \                        |                           /
                +------ one service interface (JSON-RPC, versioned) ------+
                |                                                          |
                |   engine: processes · git and GitHub · tests · standards |
                |   session handoff · toolbox · business and assets        |
                +----------------------------------------------------------+
                      your repositories · your tools · your own accounts
```

## What lives where

| Layer | Holds | Must not hold |
| --- | --- | --- |
| **Clients** | windows, keys, layout, rendering | decisions, rules, state |
| **Service interface** | the list of operations and event streams, versioned | anything client-specific |
| **Engine** | process supervision, discovery, checks, work map, git, the toolbox, business files | terminal or window concepts |

Every command in the terminal is a thin call into the engine. Today's engine runs as a small background service per workspace, so closing a client never stops your work and a second client sees the same state.

## Why this and not the alternatives

| Option | Verdict |
| --- | --- |
| **One engine, two thin interfaces** | Chosen. A feature is built once; the interfaces stay small; the terminal and the local web agree by construction |
| Separate products per surface | Rejected: duplicated logic drifts, and every fix is made three times |
| Web-first, terminal as a wrapper | Rejected: a local-first tool needs local process control, which a browser cannot do on its own |

## The local web interface

A browser cannot control processes on your computer, so the local web interface is served by the engine on your machine (`onecrew ui`), with a secure browser session. It adds no logic of its own: it shows the same state and runs the same commands as the terminal. It is **in development**.

There is no desktop app, mobile app, editor extension or SDK, and none is planned.

## Platform and language independence

OS-specific code is confined to three small modules (process control, launcher arguments, data paths). Everything else is portable. Discovery reads whatever your project declares, and your own commands cover anything else, so onecrew is not tied to a language, framework, editor, CI system or AI provider. See [the capability list](https://onecrewos.com/features.html) for what is verified on which system.

## Why Node.js for the engine

Pragmatic: one language for engine, terminal and local web server; strong process and file APIs on all three systems; fast iteration. Known cost: it must be installed until a single executable is packaged. The engine sits behind a stable interface, so a performance-critical part could be replaced later without touching any client.

## Inspecting and improving your repository's architecture

`onecrew architect` looks at the import graph of a repository (TypeScript and JavaScript today).

| Command | Does |
| --- | --- |
| `onecrew architect inspect` | lists import cycles with the files and lines that close them (an `import type` is erased when the code runs, so it closes none), layer violations from `.onecrew/architecture.json`, and files nothing imports (a heuristic: entry points and tests are skipped) |
| `onecrew architect plan --verify "<command>" --run "<command>"` | writes one step per finding and prints the plan's hash; `--run` is the command that edits, for example an agent dispatch |
| `onecrew architect apply --approve <hash>` | runs the plan only if the hash is the plan's own, and runs the verification command after each step |

Nothing changes without the approval, and editing the plan file afterwards invalidates it. Duplicated logic is not detected yet.


## Storage

State is kept in files in your repository by default, and no database is created. A narrow storage interface sits underneath, so a different place to keep data is one adapter that passes the shared test suite. Today there are two adapters: repository files, and an optional SQLite database file on your machine, created only when you ask for it. PostgreSQL and MongoDB are not provided.

`onecrew storage info` lists the adapters and what each can do. `onecrew storage migrate --from files:<folder> --to sqlite:<file>` copies every value, checks the counts and the values, and leaves the source as it was. A value that contains a credential is refused by every adapter; credentials stay in the environment. The work map, queue and ledger still use their own files; moving each onto this interface is separate work.
