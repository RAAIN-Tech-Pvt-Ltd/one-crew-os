# Installation

Requirements, the one-line install with or without Node.js, the Debian package, and installing from source.

## Requirements

| Need | Version | Why |
| --- | --- | --- |
| Node.js | 24 or newer, or none | onecrew is TypeScript run directly by Node; without it, the installer takes the download that brings its own |
| git | any recent | branch and change status, the git layer; recommended, and needed to install from the repository |
| PowerShell (Windows) or bash (macOS, Linux) | any | the launcher scripts projects use |
| Docker | optional | only for projects that run in containers |
| `gh` (GitHub CLI) | optional | issues, pull requests and your company's teams; uses your own login |
| a coding agent (Claude Code, Codex, Gemini CLI, ...) | optional | opened with `onecrew agent start`; see [Using any coding agent](agent-tools.md) |

## Install in one line

| System | Paste into a terminal |
| --- | --- |
| Windows (PowerShell) | `irm https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/main/scripts/install/install.ps1 | iex` |
| macOS and Linux | `curl -fsSL https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/main/scripts/install/install.sh | sh` |

It clones the public repository (into your local app data on Windows, `~/.local/share/onecrew` elsewhere), then walks
through five steps: check the computer, install the `onecrew` command (npm install, npm link and, on Windows, a Windows
Terminal profile with the product's logo), choose your project folder (Windows offers a folder window), answer the
[setup questions](setup.md), then open the [workspace terminal](workspace-terminal.md). Run it again to update.
`ONECREW_VERSION` picks a released version, `ONECREW_DIR` the folder, and `ONECREW_REPO` a mirror.

### With Homebrew or Scoop

| System | Commands |
| --- | --- |
| macOS and Linux, with [Homebrew](https://brew.sh) | `brew install raain-tech-pvt-ltd/tap/onecrewos-cli` |
| Windows, with [Scoop](https://scoop.sh) | `scoop bucket add raaintech https://github.com/RAAIN-Tech-Pvt-Ltd/scoop-bucket`, then `scoop install raaintech/onecrewos-cli` |

Every channel has the same package name, `onecrewos-cli`, and installs the command `onecrew`. Both bring their
own Node.js. Installed, run and removed from these addresses on Linux and on Windows 11; Homebrew has not been
tried on a Mac.

### Without Node.js or git

When Node.js 24, npm or git is missing, the same line installs the release's download for your system instead. It brings
its own Node.js, is checked against the release's `SHA256SUMS` before anything is unpacked, and stays in one folder with one
command. Set `ONECREW_BUNDLE=1` to get it on a computer that has Node.js too. Then run `onecrew setup` in your project.

| | Kept in | Command |
| --- | --- | --- |
| Windows | `%LOCALAPPDATA%\OneCrew\bundle` | `bin\onecrew.cmd` in that folder; the installer says what to add to PATH |
| macOS and Linux | `~/.local/share/onecrew/bundle` | `~/.local/bin/onecrew` |
| Debian and Ubuntu, from the `.deb` on the [release page](https://github.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/releases) | `/usr/lib/onecrew` | `sudo apt install ./onecrew_<version>_amd64.deb` (or `_arm64.deb`) puts it in `/usr/bin` |

The shell tab and the terminal in the browser need two packages this download does not carry, so they work only in a copy
installed with Node.js.

| Download | How it was checked |
| --- | --- |
| Linux x64, and its Debian package | installed and run on Ubuntu 24.04 with no Node.js |
| Windows x64 | run on Windows 11 with no Node.js on PATH |
| Linux ARM, and its Debian package | installed and run on an emulated ARM processor, not on a real ARM device |
| macOS, for Apple silicon and Intel | the files and the processor type were checked; not run on a real Mac |
| Windows ARM | the files and the processor type were checked; not run on a real device |

None of them is signed yet, so Windows or macOS may warn before the first start. Compare the file with `SHA256SUMS` on the
[release page](https://github.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/releases) if you download it by hand.

> Unverified: The clone, update and hand-over steps were tried against a local repository on Windows and Linux. macOS
> has not been tried.

## Install from source

To read or change the code, install it from its repository:

```
git clone https://github.com/RAAIN-Tech-Pvt-Ltd/one-crew-os.git
cd one-crew-os
npm install --omit=dev
npm link
onecrew --version
```

The install adds four packages, for the shell tab and the terminal in your browser. Everything else runs without any, and
the tools that build and test the product are left out (`--omit=dev`). `npm link` puts a `onecrew` command on your PATH. Run `onecrew setup` in your own repository afterwards.

> Unverified: The automated suite, including the tests that run real projects through the daemon, passes on Windows 11 (the Codex and Gemini drift checks skip where those tools are absent). macOS has not been run yet; the CI workflow runs the suite on Windows, macOS and Linux for every pull request, and the [Status](https://onecrewos.com/docs/status.html) page shows the latest result for each.

## Use it in this repository or another project

Run `npm link` once, in your clone of onecrew. The `onecrew` command then works everywhere and runs from that clone, so
pulling updates it.

Then look in the project's root folder for `.onecrew/standards.json`, and follow the matching part below.

### The project is not set up yet (no `.onecrew/standards.json`)

Open a terminal in the project's root folder.

**1. Tell onecrew about it.** This is enough to run and watch the project, and writes nothing into it:

```
onecrew init --no-business --no-visuals --no-website
onecrew status
onecrew deck
```

Leave out the `--no-...` options if you have business, visuals or website folders for it.

**2. Add rules, hooks and checks, if you want them.** This writes into the project:

```
onecrew standards detect
onecrew standards install
```

`detect` only shows what the project already has. `install` lists what it would write and asks before writing
(`--yes` confirms without asking). It keeps the files you already have. It creates `.onecrew/`, `.claude/`, `.docs/`,
`.changes/`, `CLAUDE.md`, `GEMINI.md` and `AGENTS.md`; commit them if your team should share them.

**3. Start a work map, if you want one:**

```
onecrew work add "the first thing to do"
onecrew next
```

Prefer to be asked about each choice? Run `onecrew setup` instead of these three parts: see [Guided setup](setup.md).

### The project is already set up (it has `.onecrew/standards.json`)

Someone has run the install. On a new machine, tell onecrew about the project once, then carry on:

```
onecrew init --no-business --no-visuals --no-website
onecrew next
onecrew deck
```

## Where onecrew keeps its data

onecrew writes its own settings, logs and process records **outside your repositories**: `%LOCALAPPDATA%\onecrew` on Windows, `~/.local/state/onecrew` elsewhere. Your repositories only receive files you chose during setup (rules, docs, hooks), and those belong to you.

## Update and remove

- Update: see [Updating](updating.md). One double-click or `onecrew upgrade`.
- Stop everything onecrew started: `onecrew down`. Remove its data: delete the data folder above. Files written into your
  projects stay until you delete them; `onecrew files` lists them.

## With npm

Published on npm from 0.1.1, as [`@raaintech/onecrewos-cli`](https://www.npmjs.com/package/@raaintech/onecrewos-cli).

| Channel | Package | Global install | In a project or monorepo |
| --- | --- | --- | --- |
| npm | `@raaintech/onecrewos-cli` | `npm install -g @raaintech/onecrewos-cli` | `npm install -D @raaintech/onecrewos-cli` at the repository root; `npx onecrew` in CI |

The package installs the command `onecrew` and needs **Node.js 24 or newer** on the machine.

> Warning: The package is not called `onecrew`, because "onecrew" is close to CrewAI, an established agent framework, and `onecrew` is already taken on npm and PyPI by unrelated projects. Do not install a package called `onecrew` or `one-crew` expecting this product: it is not ours.

## Install a given version

Every release is a tag in the public repository, and its release page carries the download for each system, the Debian
packages, the npm package, both install scripts and `SHA256SUMS`. Set `ONECREW_VERSION` and fetch the script of that same release:

```
$env:ONECREW_VERSION = '0.1.2'; irm https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/v0.1.2/install.ps1 | iex     # Windows
curl -fsSL https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/v0.1.2/install.sh | ONECREW_VERSION=0.1.2 sh            # macOS, Linux
```

Run either again with another version to move your copy to it, or without `ONECREW_VERSION` to go to the newest
release. A version that was never released is refused and your copy is left as it was. The public `main` branch holds
only releases, so the plain one-line install above is always the newest release. What each release changed is in its
`CHANGELOG.md`.

> Unverified: Moving between versions was tried against a local repository on Windows and Linux, not yet between two
> published releases.

Why a clone also works: onecrew has no run-time dependencies and Node runs its TypeScript directly, so the source is
the program. Tools that ship only an installer compile theirs first, and some publish no source at all.

### Other channels

| Channel | Status |
| --- | --- |
| A download for each operating system and processor that brings its own Node.js | on every release from 0.1.1 |
| Debian and Ubuntu package (`.deb`) | on every release from 0.1.1 |
| Homebrew, Scoop | published from 0.1.1: [the commands](#with-homebrew-or-scoop) |
| winget | planned: it takes only a Windows program or installer |
| Container image for CI jobs | planned |
| Pinning a onecrew version per project in `.onecrew/config` | planned |

### Globally, per project, or per monorepo

- **Globally:** install once and `onecrew` works in every repository. The simplest choice for one person with many projects.
- **In one project:** add the package as a dev dependency with the package manager the project already uses, so every clone and your CI get the same version.
- **In a monorepo:** install onecrew once at the root and keep a single `.onecrew/` folder there. Projects are found up to three folders deep (`apps/web`, `services/billing/api`), whatever their language, and every folder of the repository gives the same answer. A project can add its own rules, steps and response style: see [Monorepos](customizing.md#monorepos-and-project-settings).

## Releases and the public repository

OneCrew OS is licensed under Apache-2.0 and is published at `RAAIN-Tech-Pvt-Ltd/one-crew-os`. It holds one commit for each release.

What is built: each release runs the test suite on Windows, macOS and Linux, builds the npm package, and syncs the open-source files to the public repository as one commit and tag, so `main` there always is the newest release. The sync publishes only an explicit allowlist of paths and refuses to run if any closed code (the onecrew platform's server code) or a private key would be included. The release page then carries the notes from `CHANGELOG.md`, the commands that install exactly that version, the download for each system, the package, both install scripts and `SHA256SUMS`. The same steps can run from a maintainer's machine when CI is unavailable. Package publishing stays switched off until the registry accounts exist.

Contributions: open a pull request in the public repository with every commit signed off (`git commit -s`). CI checks the tests and the sign-off. A maintainer imports it into the development repository, where the full test suite runs on it, and labels it `imported`. It ships in the next release with your name kept and credited in the notes, and the pull request is then closed with a link to that release, because the snapshot carries it rather than a merge. Issue forms cover bug reports, capability feedback, suggestions and improvements; security problems are reported privately.

Planned: signed binaries, a software bill of materials and build provenance on each release.
