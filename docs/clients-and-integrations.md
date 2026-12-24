# Interfaces

The two interfaces OneCrew OS has, the terminal and the local web, and what is not part of the product.

One engine, two interfaces: both talk to the same engine on your machine, so they cannot disagree about what is
running or what is verified. See [how it is built](architecture.md).

| Interface | Status | What it is for |
| --- | --- | --- |
| Terminal | **available** | everything |
| Local web interface (`onecrew ui`) | **available** | the same engine in a browser on your machine; every command is there, and only a sample has been run in it so far |

There is no desktop app, mobile app, editor extension or SDK, and none is planned.

## Editors

Use OneCrew OS from your editor's built-in terminal. In a project where it is set up, the coding agents inside editors
that read `AGENTS.md` or `.claude/rules` get the same [pointers](coding-agents-see.md).
