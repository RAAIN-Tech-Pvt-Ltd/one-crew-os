# Changelog

Every release of OneCrew OS, newest first. Install a given version with the commands in the README.

## v0.1.5 (2026-12-27)

### Added

- Access for each person, on GitHub and in the Drive
- The agent screen in the terminal
- Company pages that show their data and say what they are for
- What an agent says and does reads as it should
- Pausing what keeps coming back in the Inbox
- Ready-made jobs for every role, and jobs that can be changed
- Clocking in without an id, and one press away
- The company server follows a connected computer
- The usual departments, with their folders and people

### Changed

- The Inbox uses the whole page, ten items at a time
- Installing asks for no project, and onecrew opens in any folder
- Nested tabs are a list at the left

### Fixed

- The terminal is left as it was, however the workspace ends
- Refused tools, the session list and project tabs in the terminal
- Selecting text stays in the part of the screen it began in

## v0.1.4 (2026-12-26)

### Security

- A push cannot change who may do what

### Added

- An account can be downloaded and deleted
- Pages and commands in plain words
- Say where your app answers without editing a file
- One Access page decides who can open which company document and Drive folder, and backs up staff records
- The chat reads GitHub issues and boards, and every source opens
- The chat reads documents, answers live and keeps conversations
- Repository access, seen and changed in OneCrew
- Sign-in that lasts, and sign-in pages that look like the product
- Test accounts are kept by OneCrew, with authenticator codes

### Changed

- The Inbox says what each button does, and does it

### Fixed

- Errors say what to do, and tests clean up
- A mistyped option changes nothing, and --help never starts anything
- Open pages stay current, and every server answers odd addresses
- Every page works with a keyboard and a screen reader
- Records survive merges, parallel writes and damaged files
- Connections that drop, and accounts that change
- The first commands you are told to run next work in a new project
- Reports count days on your own clock
- Answers for scripts, odd file names, and who paid for what

## v0.1.3 (2026-12-26)

### Added

- An Android test is watched as smooth video
- The chat searches Google Drive and every repository of the company
- Discord brings answers back, and people link themselves in chat apps
- Results go where you want, one place to connect, and environments from dev to production

### Fixed

- Closing a terminal never ends another program
- Choosing a coding agent on a computer without npm says what works
- Closing a terminal ends its program even when it has printed nothing
- Leaving the deck on Windows turns the mouse off
- A release has the same line endings whichever computer builds it
- A stop is reported only when what was stopped has gone
- Terminal screens that can be read on a light background

## v0.1.2 (2026-12-26)

### Changed

- One package name in every install channel

### Fixed

- The Drive form says where a folder's address comes from

## v0.1.1 (2026-12-26)

### Security

- The sign-in link of the web app on your own computer could be used again, without its token, by other programs on the same computer. Update from 0.1.0
- Taking a role away on a company server also closes a terminal that is open
- An argument you give to a script reaches it as you typed it, whatever a shell would make of it
- A damaged company record stops the work instead of reading as empty, which loosened who may do what
- On the company server, security alerts and unpublished releases are shown only to people who may change that repository
- Filing a bug from your own computer on the server can no longer answer a server Inbox item with the same number
- Someone being offboarded can no longer approve, hire, change settings or reject a decision
- The secret scan of a commit reads files whose names have an accent or another script in them
- The secret scan of an unattended job covers every file it sends, whatever its name, and what the agent committed itself

### Added

- A GitHub project board from a template, checked and kept as it was made
- GitHub sync and invitations, and every page in the server's menu
- The company server works without a computer
- Tests that stay fast as they grow
- Every assistant and the company's settings work on the server
- Connect GitHub, Google Drive and Slack with one button
- Teams, Discord, WhatsApp and Telegram connected on the Connections page, with every other service in one list
- The company server's pages on a connected computer
- Google Drive and every server page explained step by step
- Company posts on the company server
- Every pull request is tested by itself
- Sign-in window, Inbox answers, departments, one Releases page and lists that can be searched
- Update OneCrew OS from the terminal, the web and the server
- Install without Node.js or git, and a Debian package
- Send jobs to run on our platform, and read what they did from any computer

### Changed

- A client report no longer names OneCrew OS unless you add `--credit`
- Checks run what a change reaches, once
- One company owner is enough to add people
- One screen for working with agents
- Company records in the company repository, and a team record of agent work
- One layout for every screen that lists things
- Setup as a clear step-by-step form
- Seven places in the terminal and the browser

### Fixed

- A sole owner can add people and another owner
- `--help` after any command shows its help and runs nothing
- Stopping a project waits for everything it started
- The Changes page starts a branch, and adds or leaves out a file
- An automation's budget counts what was spent before a limit or a failure, and nothing more starts once it is gone
- An automation that works in several repositories continues after waiting for a limit
- A computer clock that once ran ahead no longer keeps a paid licence expired
- A company always keeps an owner, and someone whose offboarding is refused goes back to work
- The tests a change runs, and the changes a session shows, no longer miss an edit made within a second of `git add`
- The agent conversation beside the page, and pipes inside quotes
- The released package holds the web app and the policy packs
- `.env.example` and other templates can be edited by an agent, and a real `.env` is protected in every folder
- Stopping a project on a busy Windows computer waits for what it forced to end before naming it as left over
- The Tests page and the tabs of a place fit on a phone
- Ready-made jobs that fix failing tests, update dependencies or run overnight work in any repository
- `npm run check` in a clone of the public repository
- A finding made before you named a repository can be approved once you name one

## v0.1.0 (2026-12-24)

The first public version, a pre-release: expect changes between versions.

### What it does

- **Run and watch the workspace:** projects, services, recovery, the console and the deck, on screen and in the browser
- **Setup:** the guided setup, including what a repository already has
- **Standards:** rules, hooks, one check command, CI, and five policy packs with reviewed waivers
- **Session continuity:** the work map, issue import, next, resume, pause and handoffs
- **Verified delivery:** gates, a guard against weakened tests, a tamper-evident evidence ledger, a second agent's review, and approval bound to the exact change
- **Testing:** your own tests by tier, only the ones a change reaches, flaky test history, a coverage floor
- **Coding agents:** Claude Code, Codex, Gemini and others on your own accounts, several at once in separate worktrees, or the same task side by side
- **Cost:** usage by agent, model and project, with spending limits that stop a run
- **Git and GitHub:** all of it
- **Company OS:** people, access, decisions, hours, leave, roles that work in the background, the hub and the Drive
- **Your own company server:** one onecrew for the whole company on a server of yours, with GitHub sign-in and each person's own access
- **Company chat:** questions about the company, its records and its code, answered from what the person asking may read
- **Release pipeline:** a version from development to test, staging and production, with checks, bugs filed, and a go or no-go at each step
- **Founder tools:** finance model, data room readiness, investor and launch packs, playbooks, business files and brand assets
- **Reports:** what was done and proven, as a page or a PDF, or a link that expires
- **Integrations:** Linear and Jira issues in; evidence out to pull requests and Slack
- **Sync:** your work state and settings on every machine, encrypted
- **Toolbox:** audit, review, dependencies, health, scheduled checks and your own tools
