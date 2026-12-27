# Getting started

From nothing installed to your projects running, watched and handed to the next session, in ten steps. Each says what to type, what you will see and what to do if it goes wrong.

onecrew is one terminal for everything around your code: your running projects, coding agents, checks and tests, git
and GitHub, the hand-off between work sessions, and the business files and brand assets around a product.

Follow the steps in order; each one says what to type, what you will see, and what to do if it does not look like
that. It takes about ten minutes.

> Note: This guide uses the terminal. The same engine has pages in your browser: run `onecrew ui`. For a whole company, see [the company server](company-server.md). What is ready: [Status](https://onecrewos.com/docs/status.html).

## Before you start

The one-line install in step 1 works on any computer: without Node.js 24, npm or git, it brings its own Node.js. With them you also get
the shell tab and the terminal in the browser, and installing by hand needs them. To see what you have, type in any terminal:

```
node --version
git --version
```

| You see | Meaning |
| --- | --- |
| `v24.0.0` or higher, and a git version | you have everything |
| a Node version below 24 | the one-line install still works. For the two extras, install the current Node.js from nodejs.org, then open a new terminal |
| `command not found` or `not recognized` | that program is not installed, or the terminal was opened before it was |

**Which terminal:** on Windows, PowerShell or Windows Terminal; on macOS, Terminal; on Linux, any.

## Step 1: Install onecrew

You install onecrew once, and it then works in every project. There are two ways; both end in the same place.

**The easy way.** Paste one line into a terminal. It checks your computer, and installs the `onecrew` command
for every folder. Then you choose: press Enter to finish and carry on with step 2, paste the address of your company's
OneCrew server to connect to it, or type a project's folder to set it up at once. Where it had to bring its own Node.js,
it finishes without asking; connect with `onecrew host connect https://<address>`.

On Windows, in PowerShell:

```
irm https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/main/scripts/install/install.ps1 | iex
```

On macOS and Linux:

```
curl -fsSL https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/main/scripts/install/install.sh | sh
```

**By hand.** In a terminal:

```
git clone https://github.com/RAAIN-Tech-Pvt-Ltd/one-crew-os.git
cd one-crew-os
npm install --omit=dev
npm link
onecrew --version
```

You should see `onecrew 0.1.5` (or a later version). If `onecrew` is not found, open a new terminal and try again;
`npm link` changes your PATH for terminals opened after it. Keep this folder: onecrew runs from it, and
[Updating](updating.md) pulls new versions into it.

## Step 2: Open a terminal in your project

onecrew works on one folder at a time, called the **workspace**. Use the root of your code repository, or, if you keep
several projects side by side, the folder that holds them.

```
cd path/to/your/project
```

On Windows you can also open the folder in File Explorer, type `powershell` in the address bar and press Enter.

## Step 3: Look first

```
onecrew look
```

It shows what this repository runs and how each project starts, which tests it found, what stands out (a committed `.env`,
skipped tests with no reason, variables nobody wrote down), whether your coding agents would find instructions here, and
three commands to try next. It writes nothing, runs none of your commands, and needs no setup, network or sign-in.
`onecrew look --json` gives the same to a script, and `onecrew look --html look.html` keeps it as a page to share.

What stands out is found by reading text and history. It points at things to read; it does not prove a fault.

## Step 4: Run the guided setup

```
onecrew setup
```

It lists what it found, then asks four questions: is this one repository or a company, which coding agent you use, whether
to add a few rules for it, and whether to save. Press **Enter** to accept the suggested answer. **Nothing is written until
you confirm at the end**, and Ctrl+C leaves without saving.

```
  This repository: /home/you/shop
    api              npm run start
    web              npm run dev

  What are you setting up?
    1) Just this repository: three short steps
    2) A whole company: this repository, and its business, picture and website folders, people and shared documents
```

Each line is a **project**: something onecrew can start, stop and watch. A folder with a `package.json`, Makefile, VS Code
tasks or similar is found on its own; you do not have to change your projects.

When you save, it starts your first project and runs the first check. Business, website and company steps wait behind
`onecrew setup --all`; each is described in [Guided setup](setup.md). If your repository already has rules, hooks or docs
of its own, they are kept; see [Existing setups](existing-setups.md).

| If | Do this |
| --- | --- |
| no project is listed | it still works for business files and assets; check you are in the right folder, then see [Projects and scripts](projects-and-scripts.md) |
| a question is unclear | accept the default: every answer can be changed later, and each step names the command that changes it |
| you want no questions | `onecrew setup --yes` takes the defaults for one repository and adds no rules; `onecrew setup --all --yes` takes the default of every step |

## Step 5: Open the workspace terminal

```
onecrew
```

This is where you work from now on. It shows your projects and a short menu, then waits at the `onecrew>` prompt:

```
onecrew: api, web, repo  (C:\code\shop)
  Run        start  (api, web)   start <project|all>   stop   restart   status   up (none chosen)
  Deck       deck  (every project live on one screen; Esc leaves)
  Agents     agent   agent start claude|gemini|codex [project]   dispatch "<task>"
  Work       next   work add "<title>"   git status   pr   tests changed
  More       help   quit (leaves; projects keep running)   down (stops everything)
onecrew>
```

At this prompt you type commands **without** the word `onecrew`: `start`, not `onecrew start`. Outside it, in a normal
terminal, every command works with `onecrew` in front. Press Enter on an empty line to see the menu again, `?` for
every command, and Tab to complete a name.

## Step 6: Start your projects and watch them

```
start
```

`start` on its own starts your default projects (chosen in setup). `start web` starts one, `start all` starts every
project that has something to start. You will see one line per project:

```
started api   (logs api)
started web   (logs web)
```

Then open the **deck**, the live view of everything running:

```
deck
```

```
+- api  RUNNING pid 18328 20s  git 0 changed -------------------------------+
| [up] API http://localhost:5310                                            |
| GET /orders 200 12ms                                                      |
| stop api | restart api | rebuild api | logs api                           |
+---------------------------------------------------------------------------+
```

Each panel shows whether the project is running, whether its link answers (`[up]` or `[down]`), its latest output and
the commands for it. You can type commands at the bottom of the deck too. **Esc** leaves the deck.

**Closing the window never stops your projects.** They keep running in the background; open `onecrew` again to see
them. `stop web` stops one, `down` stops everything.

| If | Do this |
| --- | --- |
| a project asks a question (for example which device) | answer with the number shown; save the answer with `config set startOptions.<project> "<options>"` so it stops asking |
| a project shows `[down]` | read its output with `logs <project>`; it may still be starting |
| `start` says a project has no start script | it has scripts but no obvious one to start: `scripts <project>` lists them and `run <project>/<script>` runs one |

## Step 7: Open your coding agent

```
agent
```

lists the coding agents onecrew knows (Claude Code, Codex, Gemini CLI, OpenCode, Copilot CLI and others) and which are
installed. To open one in a project's folder:

```
agent start claude web
```

The agent opens with its own screen, signed in with your own account; onecrew stores no key. Quit the agent the usual
way to come back to `onecrew>`. If you added the standards kit, the agent reads the same rules and hooks every time.
More in [Using any coding agent](agent-tools.md) and [Agent sign-in](agent-sign-in.md).

Not sure how to go about a piece of work? `workflow suggest "<what you want>"` names a ready-made one, with the points
where you decide. See [Workflows](workflows.md).

Want shorter answers, or to learn as the agent builds? `style` shows the choices and switches between them; the default,
`balanced`, leaves the agent as it is. See [Response styles](response-styles.md).

## Step 8: Check your work

With the standards kit installed:

```
standards check
```

runs every check: your own lint and test commands plus onecrew's (secrets, links, protected files). Each line says
`pass`, `FAIL` with a fix, or `skip`; a skipped check is never counted as passed.

Slow checks do not have to stop you. `checks start --full` runs them in the background; carry on working, then
`checks status` or `checks wait` for the result. See [Slow checks in the background](background-checks.md). Tests have
their own command, `tests`: see [Testing](testing.md).

## Step 9: End the session so the next one knows where you are

Keep a list of what to do:

```
work add "Add a refund button to the checkout"
next
```

When you stop for the day:

```
pause --summary "Button is on the page" --next "Call the refund API"
```

The next session, yours or a coding agent's, runs `resume` (or `next`) and sees what was done, what is next and the
state of the repository, measured rather than remembered. See [Session handoff](session-continuity.md).

## Step 10: Stop for the day

```
quit
```

leaves the workspace terminal and **keeps your projects running**. To stop everything onecrew started:

```
down
```

## The everyday commands

`onecrew help` lists the commands most days need, by what they are for: run projects, hand work over, check work and use
agents. Once your workspace keeps a company, it adds `company setup`, `role` and `inbox`. Every other command is listed by
area under `onecrew help advanced`. `onecrew help start`, or `onecrew start --help`, says what one command takes and
runs nothing.

## What to read next

| You want to | Read |
| --- | --- |
| set up a company, a server for it and its people | [Choose your setup](choose-your-setup.md) |
| understand each setup question | [Guided setup](setup.md) |
| run any script, like an editor's task list | [Projects and scripts](projects-and-scripts.md) |
| see every command of the workspace terminal | [The workspace terminal](workspace-terminal.md) |
| add rules, hooks and checks | [Standards kit](standards-kit.md) |
| keep the company files and brand beside the code | [Business and digital assets](business-and-assets.md) |
| fix something that does not work | [Troubleshooting](troubleshooting.md) |
