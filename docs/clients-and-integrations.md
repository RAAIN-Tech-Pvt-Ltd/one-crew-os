# Interfaces

Where you can use OneCrew OS: the terminal, the browser on your computer, your company's server, and phones.

One engine behind every interface, so they cannot disagree about what is running or what is verified. See [how it is built](architecture.md).

| Interface | Status | What it is for |
| --- | --- | --- |
| Terminal | **available** | everything |
| Local web interface (`onecrew ui`) | **available** | the same engine in a browser on your machine; every command is there, and only a sample has been run in it so far |
| [Company server](company-server.md) | **available** | people, decisions, chat, assistants and GitHub for the whole company, in any browser, at your own address |
| Company server on Windows itself | **planned** | built when a company needs it. Today it takes [a Linux server](company-server.md#why-a-linux-server); the people who use it can have any computer |
| Phone | **available** | the company server's pages fit a phone, and you can add them to its home screen |

All of it is in pre-release. On a phone or a computer it opens in the browser: there is no separate app to install from an
app store. To build on it, install the npm package
[`@raaintech/onecrewos-cli`](https://www.npmjs.com/package/@raaintech/onecrewos-cli) and call its `onecrew` command from
your scripts, CI or program: many commands answer with `--json`. It is the one package OneCrew OS publishes; it has no functions to import.

## Install it

Homebrew, Scoop, npm, the one-line install and downloads for Windows, macOS and Linux: [Installation](installation.md).

## Editors

Use OneCrew OS from your editor's built-in terminal. In a project where it is set up, the coding agents inside editors
that read `AGENTS.md` or `.claude/rules` get the same [pointers](coding-agents-see.md).
