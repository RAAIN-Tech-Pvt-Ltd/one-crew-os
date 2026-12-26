# Troubleshooting

The problems people hit, what each means, and the fix.

## `onecrew` is not found

Run `npm link` inside the onecrew repository, then open a new terminal. Check `node --version` is 24 or newer.

## Company server, GitHub sign-in or inviting people

Each guide ends with its own table of problems: [GitHub](github-app.md), [the server](company-server.md),
[your team](onboard-your-team.md), [the server's pages](company-server-pages.md), [Google Drive](google-drive.md) and
[your computer](connect-your-computer.md).

## "No workspace here"

onecrew looks for a folder with projects (a `dev-run` launcher or its own scripts) at or above where you are, and for registered workspaces. Run `onecrew setup` in your repository, or pass `-C <folder>`.

## The background service will not start

Look at `daemon.log` in onecrew's data folder (`%LOCALAPPDATA%\onecrew\workspaces\<name>` on Windows, `~/.local/state/onecrew/workspaces/<name>` elsewhere). Common causes: another copy of onecrew is mid-start (wait a few seconds), or antivirus is blocking the named pipe. `onecrew daemon restart` starts a clean one; your projects keep running and are re-adopted after verification.

## A project shows "adopted"

It was started before the service restarted. onecrew verified it is still the same process and keeps following it. Input still works. Nothing to fix.

## A project shows "LOST"

onecrew could not prove the recorded process is still running, and no exit record exists. It is deliberately **not** shown as running. Start it again, or check for leftovers with `onecrew cleanup`.

## `cleanup` lists processes I did not expect

They match your projects' launchers but onecrew did not start them: usually an older console. They are listed, not killed. Stop them with `onecrew cleanup --yes`.

## A hook blocked my edit or commit

The message says which check failed and why. Fix the cause. To skip the slow local checks for one command: `ONECREW_SKIP_LOCAL_CHECKS=1 git commit ...` (CI still runs them). Never loosen a check to pass.

## "settings.json is not valid JSON"

onecrew will not rewrite a settings file it cannot parse. Fix the JSON, or choose "keep" for the agent hooks in setup.

## Git hooks written but not active

Another tool (the pre-commit framework, husky, or a custom `core.hooksPath`) manages your hooks, so onecrew did not take over. Call `onecrew standards check --tier fast --staged` from that tool.

## Windows: scripts do not run

onecrew starts PowerShell launchers with an execution-policy bypass for that process only. Shell scripts (`.sh`) need bash (for example Git Bash); without it they are not offered.

## Something looks wrong with the work map

`onecrew work verify` checks the journal chain. `queue.json` is plain JSON in git, so `git log -p .todo/queue.json` shows every change; restore an earlier version if needed. A damaged file is never overwritten, and this holds for every
settings file and record: onecrew says which file cannot be read and changes nothing until you fix it or put back a good copy.
