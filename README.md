<img src="logo.svg" width="72" alt="OneCrew OS logo">

# OneCrew OS

**Keep every coding agent and repository on track: nothing is lost between sessions, and nothing is called done without proof.**

Run and watch every project, hand work from one session to the next, and check what an agent says it did, with one
command: `onecrew`.

It is not an agent framework and not a coding agent: it runs the work around the agents you already use.
Bring your own agent (Claude Code, Codex, Gemini CLI and others) and your own account. onecrew sells no model usage
and keeps its data on your computer.

## What you get

| | |
| --- | --- |
| **Run** | every project in a monorepo or workspace live on one screen: start, stop, logs, tests |
| **Work** | a work map and handoff in your repository, so no session starts from zero |
| **Guide** | ready-made workflows for development, quality and operations, with your approvals |
| **Agents** | several accounts without switching by hand, a model per phase, a second agent's review, usage and run KPIs, and any run exported as an OpenTelemetry trace (`onecrew runs export`) |
| **Ship** | version, cutoff, go or no-go, deploy, smoke test, rollback, hotfix, feature flags, DORA measures |
| **Protect** | rules, hooks, checks, secret scanning and protected paths, per repository and per project, and five free policy packs (`onecrew policy`) |
| **Test** | only the tests a change reaches, and after a small fix only what that fix reaches; the choice checks itself, and nothing reused is called passed ([how](docs/testing.md)) |
| **Know** | skipped tests and silenced warnings without a reason, undocumented variables, hotspots |

## Install

One line. It uses your [Node.js](https://nodejs.org) 24 or newer and git; without them it installs a download that brings its
own Node.js.

**Windows (PowerShell)**

```
irm https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/main/scripts/install/install.ps1 | iex
```

**macOS and Linux**

```
curl -fsSL https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/main/scripts/install/install.sh | sh
```

**Debian and Ubuntu**, with nothing else installed: download the `.deb` for your processor from the
[release page](https://github.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/releases/tag/v0.1.4), then
`sudo apt install ./onecrewos-cli_0.1.4_amd64.deb`.

The scripts clone this repository, install the `onecrew` command for your user (npm install and npm link) and set up a
project step by step. They never ask for administrator rights. Run them again to update. You can
[read them](scripts/install/install.sh) first.

**A given version**

Every release is a tag. Name it in `ONECREW_VERSION`, and fetch the script of that same release:

```
$env:ONECREW_VERSION = '0.1.4'; irm https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/v0.1.4/install.ps1 | iex
```

```
curl -fsSL https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/v0.1.4/install.sh | ONECREW_VERSION=0.1.4 sh
```

Run either again with another version to move your copy to it, or without `ONECREW_VERSION` to go to the newest
release. The [release page](https://github.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/releases/tag/v0.1.4) carries a
download for each system, the npm package and both scripts, listed in
[`SHA256SUMS`](https://github.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/releases/download/v0.1.4/SHA256SUMS).

**From source**

```
git clone https://github.com/RAAIN-Tech-Pvt-Ltd/one-crew-os.git
cd one-crew-os
npm install --omit=dev
npm link
```

Cloning is enough to run it, because Node runs its TypeScript directly. The install adds four small packages, for the
shell tab and the terminal in your browser, and none of the tools that build and test the product.

The npm package is [`@raaintech/onecrewos-cli`](https://www.npmjs.com/package/@raaintech/onecrewos-cli). Install it with
`npm install -g @raaintech/onecrewos-cli`. Packages named `onecrew` or `one-crew` on any registry are **not** this product.

## Quick start

In your project's folder:

```
onecrew look                       what it runs, how it is tested and what stands out; no setup, writes nothing
onecrew setup                      asks step by step; keeps every file you already have
onecrew                            the workspace console
onecrew deck                       every project on one screen
onecrew workflow suggest "fix the login bug"
```

`onecrew look --html look.html` keeps the same result as a page you can share.

## Everyday commands

| You want to | Command |
| --- | --- |
| see what a repository holds | `onecrew look` |
| run and watch projects | `onecrew deck`, `onecrew start <project>`, `onecrew logs <project>`, `onecrew down` |
| add rules, hooks and checks | `onecrew standards install`, `onecrew standards check` |
| hand work between sessions | `onecrew next`, `onecrew pause`, `onecrew resume` |
| work the right way | `onecrew workflow`, `onecrew release next` |
| use agents | `onecrew agent start <name>`, `onecrew account discover`, `onecrew models`, `onecrew agent review` |
| see what happened | `onecrew usage kpi`, `onecrew release metrics`, `onecrew insights` |
| run only the tests a change reaches, and see which are slow or flaky | `onecrew tests`, `onecrew tests select`, `onecrew tests report` |
| git and GitHub | `onecrew git status`, `onecrew pr` |
| update | `onecrew upgrade` (from source), or run the install script again |

`onecrew --help` shows the everyday ones, `onecrew help <command>` says what one takes, and `onecrew help advanced` lists every command.

## Guides

Three start from a problem, and `examples/shop` has everything to follow them:
[move a task between Claude Code and Codex](docs/guide-move-a-task.md),
[check what an agent says it finished](docs/guide-check-an-agents-work.md) and
[run agents on several repositories on Windows](docs/guide-several-repositories-on-windows.md).

Every guide is in [docs](docs/getting-started.md): [getting started](docs/getting-started.md),
[projects and scripts](docs/projects-and-scripts.md), [handing work between sessions](docs/session-continuity.md),
[rules and checks](docs/standards-kit.md), [coding agents](docs/agent-tools.md) and
[when something goes wrong](docs/troubleshooting.md). To change the code, start with [how it is laid out](docs/code-map.md).

## Your data and your code

- Settings, logs and records live outside your repositories (`%LOCALAPPDATA%\onecrew` on Windows,
  `~/.local/state/onecrew` elsewhere). Repositories receive only the files you choose.
- onecrew stores no credential. It starts each vendor's own command with your sign-in or the key variable you name.
- Your agent sends code to its provider under that provider's terms; `onecrew agent review` sends your changes there.
- Use only your own accounts, and check each provider's current terms before relying on switching or automation.

## Status

Early. It has been tried on Windows and Linux; macOS has not been run. Agent features are tested with
stand-in providers.

| Surface | Status |
| --- | --- |
| Terminal | pre-release: npm, Homebrew, Scoop, one-line install, downloads |
| Local web (`onecrew ui`) | pre-release |
| Company server, in a browser or on a phone | pre-release |

## Versions and releases

`main` holds only releases: each release is one commit and one tag, such as
`v0.1.4`, and nothing is pushed here between
releases. [CHANGELOG.md](CHANGELOG.md) lists what each one changed, and its GitHub release page has the same notes
with the files to download. Versions are `X.Y.Z`: a breaking release, a feature release and a fix. Every version below
1.0.0 is a pre-release, and a feature release may change how something works.
A release that changes how something you use behaves says so under **Breaking changes**. Only the newest release
receives fixes.

`onecrew --version` names the version you run.

## Help, bugs and security

- Questions and bugs: [open an issue](https://github.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/issues/new/choose); where to ask what is in [SUPPORT.md](SUPPORT.md).
- Security problems: do not open an issue; see [SECURITY.md](SECURITY.md).
- Contributing: [CONTRIBUTING.md](CONTRIBUTING.md) and [how the code is laid out](docs/code-map.md). Develop with `npm ci` then `npm run check`.
- Everyone here follows the [code of conduct](CODE_OF_CONDUCT.md).

## License

[Apache License 2.0](LICENSE). Everything here is free, for one person or a company, on every machine you use.
"OneCrew OS" and "onecrew" as product names are not licensed under it (see [NOTICE](NOTICE)). Anyone can publish a
module of their own: `examples/word-count` is one to start from.
