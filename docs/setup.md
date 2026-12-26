# Guided setup

Every step of onecrew setup, what it asks, what it changes, and how to change it later.

`onecrew setup` first asks one thing: are you setting up just this repository, or a whole company? **Nothing is written
until you confirm at the end**, and you can run it again at any time.

## Just this repository

Four questions, counting that one:

| Question | What it decides |
| --- | --- |
| What are you setting up? | One repository, or a company with its folders and people |
| Which coding agent do you use? | The agent this repository works with. One already signed in on this computer is suggested |
| Add a few rules for it? | 14 or so ordinary files: secrets and lock files are not edited by an agent, work carries over to the next session, and nothing is called done unchecked. The test command of each project is found and recorded in `.onecrew/standards.json` |
| Save? | Enter saves, starts your first project and runs the first check. `s` saves only. `n` writes nothing |

It ends by naming what you can add later: `onecrew setup --all` for every step below, and `onecrew company setup`.

## A whole company, or every step

Choose the company at the first question, or run `onecrew setup --all`. There are eleven steps. Each says what it is for
before it asks and shows a suggested answer. A flag that answers one of them, such as `--business <path>` or
`--standards standard`, goes this way too.

**To answer a question,** press Enter to accept the value in `[brackets]`, or type your own. Ctrl+C leaves without
saving. A folder that does not exist is asked again. If onecrew is already set up in the folder, setup says so: run it
only to change something.

```
onecrew setup            # asks; one repository takes four questions
onecrew setup --all      # every step
onecrew setup --yes      # no questions: the defaults for one repository, without the rules
onecrew setup --yes --standards standard   # the same, with the standards kit
onecrew setup --help     # flags that pre-answer steps
```

## In the browser

**Settings**, **Setup** asks the same questions as a form. The steps are listed with where you are, choices are ticked instead of
typed, and what is suggested is filled in already.

| Card | What it goes through |
| --- | --- |
| **Your company** | the seven parts of the [company setup](company-os.md), with where each stands. Each is saved by itself, and one can be opened alone |
| **This repository** | the three short steps above |
| **Everything on this computer** | all eleven steps |

**Back** returns to the question before. On the last step, **Change** beside a line goes back to the step it came from. A setup
begun in the browser can be carried on in the terminal, and the other way round.

## Leaving and coming back

Setup keeps your answers on this computer after each one, so closing the window, pressing Ctrl+C or a sign-in that goes
wrong loses nothing you typed. The next `onecrew setup` from the same folder says which step you reached and offers:

- **Continue where I left off** (Enter): the questions you answered are passed through with your answers, and the first
  unanswered one is asked. Type `back` at any question to change the one before it.
- **Start over**: the kept answers are removed and every question is asked again.

Two answers are never kept: whether to open a sign-in (it is offered again if the agent is still not signed in) and the
final yes at the review. Nothing in your project is changed until that final yes. The answers are removed once setup
saves. They live in onecrew's data folder, in `setup/progress-<id>.json`, one file per folder setup starts from, readable
only by you. `onecrew setup --yes` neither offers nor keeps them.

## Signing in from setup

A sign-in opened from step 7 gets the keyboard and the screen to itself: setup stops reading keys until it ends, so no
key is split between the two and a Ctrl+C there closes only the sign-in. When it ends, setup switches off terminal modes
the program may have left on (bracketed paste, mouse and focus reports) and drops the terminal's late answers, then
checks again whether a sign-in is there; the sign-in's exit code alone is not taken as proof.

## The steps

| Step | What it decides | Changed later with |
| --- | --- | --- |
| 1. Your machine | Checks Node, git, Docker, your shell. A missing tool only limits what needs it | nothing to change |
| 2. Workspace | The root: your code repository, or the folder holding your projects. Lists every project found and how many scripts each has | `onecrew -C <dir>` |
| 3. Companions | Where your **business**, **visuals** and **website** live. Business content is best in its own repository, separate from the code: developers usually do not need access to plans, prices and decisions, and a folder this account cannot read is recorded as the owner configured it and reported as such. Visuals may share the product's repository or live in their own; the website lives with the website project | `onecrew init --business <path>` |
| 4. Default projects | What `start`, `restart` and `rebuild` act on with no name | `onecrew config set defaultProjects web,api` |
| 5. Start automatically | Projects that start by themselves when you open the console, and with `onecrew up` | `onecrew config set autoStart web` |
| 6. Checks and the deck | Your check command, and whether the deck opens after you start projects | `onecrew config set checkCommand "..."` |
| 7. AI agents | Every coding agent you use, chosen together. Agents already signed in on this computer are named in the list and are not signed in again. What is missing is installed where onecrew can (a plain npm package); for a subscription account that is not signed in yet, the agent's own sign-in opens right there (Claude Code's `claude auth login` where it has it). If that sign-in fails or is closed, setup carries on. An API key stays in the vendor's variable, and the step ends saying where each assistant stands - ready to work, or the exact step that is left. **Stores no key; onecrew sees none of the credentials** | `onecrew agent use <name>`, `onecrew account login <id>` |
| 8. Standards kit | A preset (minimal, standard, strict), or parts one by one; whether agent signatures are refused; your scripts, and the tests of each project, as check steps; for each part the repository already has, what to do about it | `onecrew standards install`, `onecrew standards set` |
| 9. Session continuity | Where the work map lives, where items come from (you, GitHub issues, a markdown checklist) | `onecrew standards set workDir ...`, `onecrew work sync` |
| 10. Company OS | Where company records live (one person or a team), and whether to set up Company OS right after saving: you as the company owner, your GitHub organization, departments, the repositories that hold company knowledge, the sign-in rule and the company Google Drive. Each part is saved as it is done and can be skipped | `onecrew company setup`, `onecrew storage plan` |
| 11. Review | Shows everything that will be saved and where; you confirm | `onecrew setup` |

After the review saves, a few extras are offered, each skipped with Enter. One of them, in a repository on GitHub with no `.onecrew/board.json` yet, is the project board: type the project as `owner/number`, see which of its statuses each state of the work would move to (only statuses with the same name are matched, and none is ever created or renamed), and save the mapping with a yes. Change it later with `onecrew board map`, and check it with `onecrew board doctor`.

## Companions and names

onecrew looks for a business, visuals and website companion in this order:

1. a sibling repository named `<repo>-business`, `-internal`, `-company`, `-hq`, `-strategy` (visuals: `-visuals`, `-brand`, `-assets`, `-media`; website: `-website`, `-site`, `-www`); shorter prefixes of the repository name are tried too
2. a folder with that suffix inside your repository

You can override any of it: a path (`--business ../company-notes`), a name (`--business-name notes`), `--single-repo` to keep everything inside one repository, or `--no-website` to say you have none. A companion that does not exist can be created with a short README (the business one also gets its writing rules).

## Auto-start and default projects

Two separate lists, because they answer different questions:

- **Default projects**: what `start` means when you type nothing after it.
- **Auto-start**: what comes up on its own when you open the console or run `onecrew up`.

A project that asks a question when it starts (for example which device to run on) asks you the first time. Save the answer with `onecrew config set startOptions.mobile "-Device emulator-5554"` and auto-start stops asking.

## The standards kit during setup

Step 9 offers the [standards kit](standards-kit.md): rules, docs, change records, agent skills, hooks and checks. You pick a preset (minimal, standard, strict) or choose parts one by one. If your repository already has some of it, setup shows what exists and asks per part; see [Existing setups](existing-setups.md). Agent sign-in is explained in [Agent sign-in](agent-sign-in.md).

## What setup writes

| Where | What | Owner afterwards |
| --- | --- | --- |
| onecrew's data folder | your workspace settings | onecrew |
| your repositories | only the standards and companion files you chose | you |
| `.onecrew/standards.json` and `.onecrew/standards.lock.json` | the kit's options and a record of what it wrote | shared with your team; no secrets |
