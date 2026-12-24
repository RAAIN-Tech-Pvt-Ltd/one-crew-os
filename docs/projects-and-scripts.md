# Projects and scripts

Start, stop and watch every project; run any script a project declares, the way an editor's task list does.

## Projects

A **project** is any folder onecrew can run or reason about. onecrew finds them without changing them:

- folders with a `dev-run` launcher (`dev-run.ps1` on Windows, `dev-run.sh` elsewhere);
- any other folder that has its own scripts (see below);
- in a git repository, projects grouped in folders, up to three deep (`apps/web`, `services/billing/api`). Test,
  fixture, example, build and vendor folders are not looked into, nor is a repository inside the repository;
- a .NET solution: each web app or worker in it is a project of its own, and the solution starts them all (see below);
- a database project: a folder of SQL files (tables, routines, a migration chain), or one with a migration tool's
  config (`flyway.conf`, `liquibase.properties`, `sqitch.plan`, `atlas.hcl`, `alembic.ini`). It is listed even when
  nothing in the repository runs its server;
- the workspace root itself, as the project named `repo`;
- your visuals and website repositories, when they have scripts.

Folders that only say how things are shipped are not projects: anything inside `infra/`, `deploy/`, `deployment/`,
`ops/`, `k8s/`, `kubernetes/`, `helm/`, `charts/`, `terraform/`, `ansible/` or `pulumi/`, and a folder nested in a
group whose only command is a compose file (a self-hosted bundle, an Android build container). Such a folder is a
project only when it has scripts of its own (a `package.json` start script, say), or when you add it.

Names are short: a common prefix is removed, so `shop-web` and `shop-api` become `web` and `api`.

### How each kind starts

`start` runs a project's own start script (`dev`, `start`, `serve`, ...) when it declares one. Otherwise it uses the
command its stack has, so no script needs to be written for it:

| Project | `start` runs |
| --- | --- |
| .NET project that builds a program or web app | `dotnet run` |
| .NET solution with one web app or worker | `dotnet run --project <its .csproj>`, from the solution folder |
| .NET solution with several | each one as its own project, named `<solution>-<path>` (`backend-erp-api`); `start <solution>` starts them all, `stop <solution>` stops them all |
| Database project | the database service of the repository's compose file, from that file's folder: `docker compose -f compose.dev.yml up postgres`. A file named for local use (`dev`, `local`) wins, then one beside a program; files for production, builds, CI or monitoring are not used |
| Flutter app with platform folders | `flutter run` |
| Python | `uvicorn main:app --reload` for FastAPI or Starlette, `flask --app app run` for Flask, `python main.py` otherwise; through `uv run` or `poetry run` when the lockfile says; Django: `python manage.py runserver` |
| Maven | `mvn spring-boot:run`, `mvn quarkus:dev` or `mvn mn:run`, by its plugin (the wrapper when there is one) |
| Gradle | `gradlew bootRun`, `gradlew quarkusDev` or `gradlew run` by its plugin; an Android app is not a server: `gradle-install-debug` installs it on request |
| Go | `go run .`, or the first program under `cmd/` (`go run ./cmd/api`); each program is a script |
| Rust | `cargo run` for a binary crate |
| Ruby, PHP, Elixir | `bin/rails server` or `bundle exec rackup`; `php artisan serve` or `php -S` for Symfony; `mix phx.server` for Phoenix |
| Docker Compose | `docker compose up` |

The other programs of a solution, such as migrations, are scripts: `run backend/dotnet-run-erp-migration`. A database
project with no server to start says so when you start it, and how to give it one. `projects` shows each project's
start command.

### Adding a project onecrew did not list

Give the folder. What it is and how it starts are read from it; a start command is asked only when nothing there says:

```
onecrew projects add src/backend
onecrew projects add api --dir services/api
onecrew projects add website --dir . --command "npm run site:serve"
```

`onecrew setup` asks the same way: the folder, then its name. A folder that is already a project is named, not added
twice.

## Running them

| Command | Does |
| --- | --- |
| `status` | every project: state, git changes, last output, what you can type |
| `deck` | the same, live on one screen; type commands at the bottom; Esc leaves |
| `start [project\|all]` | start (no name: your default projects) |
| `up` | start the projects you chose to start automatically |
| `stop [project\|all]` | stop it and everything it started |
| `restart`, `rebuild` | stop then start; rebuild asks for a clean build |
| `logs <name> [n]` | the last lines; `onecrew logs web -f` follows |
| `mute` / `unmute <name>` | hide or show live output |
| `send <project> <text>` | type into a running project (one character goes as typed) |
| `reload <project> [full]` | hot reload and hot restart for Flutter projects |
| `cleanup [--yes]` | list processes left behind; stop them only with `--yes` |
| `down` | stop everything and the background service |

`onecrew ports` lists the local ports and addresses each project has printed or declared, and notes a port a run was refused because something else held it. `onecrew free <port>` shows what holds a port and asks before it stops it.

**Closing the window never stops your projects.** They run under a small background service and survive it too. After a restart onecrew verifies each recorded process (id, start time and command line) before it calls anything running; a recycled process id is never mistaken for your project. Real exit codes are kept even when the project ended while onecrew was not running.

## Scripts: like an editor's task list

`onecrew scripts [project]` lists everything a project can run, and `onecrew run` runs it. With no argument, `run` shows a numbered picker.

| Read from | Examples |
| --- | --- |
| `package.json` | scripts, with the package manager its lockfile names (npm, pnpm, yarn, bun) |
| `.vscode/tasks.json` | tasks, with comments, variables and per-OS overrides |
| `Makefile`, `justfile`, `Taskfile.yml`, `deno.json` | targets, recipes and tasks, with their comments |
| `composer.json` | scripts |
| `scripts/`, `bin/`, `tools/` | `.ps1 .cmd .bat .sh .mjs .js .py` files, described by their first comment |
| standard commands | Cargo, Go, .NET (each program of a solution), Gradle and Maven, Ruby and Rails, PHP Artisan, Elixir and Phoenix, Swift, Python, Django, Flutter, Docker Compose, a database project's server. Marked `standard`, because the project did not declare them |

Things that run until stopped (`dev`, `start`, `watch`, `serve`) are recognized and keep running in the background with their output in `logs`. Anything else runs to completion and reports its real exit code.

```
onecrew scripts web
onecrew run web/build
onecrew run test --watch
```

> Note: A `.sh` script is offered on Windows only when bash is installed. Scripts are never executed while discovering them; onecrew only reads files.

## Toolchain commands

`commands [project]` lists what a project's toolchain usually needs, with the exact command, so you do not have to
remember it: `npm ci`, `pnpm install --frozen-lockfile`, `docker compose up`, `flutter doctor`, `uv sync`,
`dotnet restore`, `go test ./...` or `cargo build`. They are found from the project's files (`package.json` and its
lockfile, `pubspec.yaml`, `pyproject.toml`, a compose file, `*.csproj`, `go.mod`, `Cargo.toml`). The command lists and
never runs: to run one, type it after a bang in the project, for example `!npm ci`.

A project adds its own in `.onecrew/commands.json`; an entry with the same text replaces the detected one, and a
broken file is reported instead of ignored:

```json
{ "commands": [{ "command": "make seed", "description": "load sample data" }] }
```

Tab completion of these commands is not built.

## Phones, tablets and emulators

`onecrew devices` lists what is connected: USB and wireless Android devices, running and installed Android emulators, and on macOS the iOS simulators. It uses `adb`, the Android `emulator` and `xcrun simctl`, whichever are installed; if one is missing it says how to get it and exits with 1. OneCrew installs and pairs nothing.

| Command | Does |
| --- | --- |
| `onecrew devices` | the list; a device used before but absent shows as offline |
| `onecrew devices --json` | the same for tools, with a stable id such as `android:R58M12ABCDE` |
| `onecrew devices select <id>` | records the target device; only a connected, authorized device can be chosen |
| `onecrew devices forget <id>` | drops a remembered device |

An unauthorized device tells you to accept the USB debugging prompt on it. The selected device is recorded for the workspace; run and the quality checks do not read it yet.

## Starter files and launchers

`onecrew starter` adds optional files that make a project easy to open. It is a dry run until you say `apply`.

| Command | Does |
| --- | --- |
| `onecrew starter` | lists every file it would write and whether each is new, the same or different; writes nothing |
| `onecrew starter apply [--target project\|desktop\|startmenu\|<folder>]` | writes them; `--target` can be repeated, `--no-files` writes only launchers |
| `onecrew starter remove` | removes the files that are still exactly as written |

The starter files are `.vscode/tasks.json` (deck, start, checks), a short `onecrew.md` with the first-run command for the project kind, and `run.sh` or `run.cmd`. The launcher is a `.cmd` on Windows, a `.command` on macOS and a `.desktop` file on Linux, in the project, on the desktop, in the start menu (the applications folder on macOS and Linux) or in a folder you name. If a file already exists and differs, nothing is written until you name it with `--overwrite <path>`. A Windows `.lnk` shortcut and a taskbar pin are not created: the launcher is a `.cmd`, and the operating system leaves pinning to you.

## Tasks of the `dev-run` contract

If a project uses `dev-run`, onecrew also supports its tasks (`test`, `lint`, `build`, `format`, `task <project> <name>`), its device-choice prompts, and the links it prints. Existing launchers keep working, unchanged.

See also [the workspace terminal](workspace-terminal.md) for agents and monitoring.

## The deck

The deck is one screen over every project, whatever its language, framework or operating system. Open it with
`onecrew deck`, or type `deck` in the console. It redraws only what changed.

`onecrew deck shortcut` writes a double-click launcher into the folder (`onecrew-deck.cmd` on Windows, `.command` on macOS,
`.desktop` on Linux; `--all` writes the three). The macOS and Linux launchers have not been tried.

| Key or command | Does |
| --- | --- |
| Tab | completes a command or project name |
| Up and down | earlier commands |
| `focus <project>` | one project on the whole screen; Esc returns |
| Esc | leaves the deck; projects keep running |

A link a project reports is marked `[up]` or `[down]` by asking it, because a running process is not always a ready
service. `logs <name> [lines] [text]` shows the last lines, or the newest lines containing the text. A burst of output
too large to print is shortened on screen with a count of what was left out; the log file keeps everything.

## Dev commands by ecosystem

`onecrew dev` lists the dev command found for each ecosystem in the repository: `npm run dev` for Node, `flutter run`, `docker compose up`, `go run .`, `cargo run` and `python manage.py runserver` for Django. It does not install a runtime. Each line shows whether the command has ever worked and whether its tool is on your machine; when the tool is missing the line gives the command to get it, and nothing is run.

- A found command is `unverified` until it has run. It becomes `verified` once it stays alive after printing, and `failed` if it exits with an error. Changing the command makes it `unverified` again.
- Nothing runs until you read the list and allow it with `onecrew trust`. A changed command asks again.
- Add or replace a command in `.onecrew/dev.json`: `{ "projects": { "api": { "command": "make dev", "cwd": "services/api" } } }`.

Starting and stopping these commands from the terminal or the web goes through one interface (`DevEnvironmentPort` in `src/devenv.ts`), so another runtime, such as a container or a remote host, can be added by writing one adapter that passes `test/devenv-conformance.ts`. Wiring the engine's start and stop to it is not done yet.
