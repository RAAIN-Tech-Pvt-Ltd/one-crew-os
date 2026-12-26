import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, join, resolve } from 'node:path';
import { Client, shutdownDaemon } from './daemon/client.ts';
import { lookCommand } from './look.ts';
import { VERSION } from './daemon/supervisor.ts';
import { initWorkspace } from './init.ts';
import { companyName, companyOsName, planRename, remoteOf } from './company/identity.ts';
import { Cancelled, runSetup } from './setup.ts';
import type { SetupIO } from './setup.ts';
import { docsCommand, helpCommands } from './docs.ts';
import { adviseCommand, offerStructure, structureCommand } from './structure/cli.ts';
import { kickstartCommand } from './kickstart/kickstart.ts';
import type { InitOptions } from './init.ts';
import type { CompanionRole } from './workspace.ts';
import { COMPANION_ROLES, findWorkspaceRoot, guessCompanion, isSetUp, loadConfig } from './workspace.ts';
import { helpRequest } from '../ui/command-help.ts';
import { everydayHelp, keepsCompany } from '../ui/everyday.ts';
import { PROJECTS_HELP, projectsCommand } from './projects.ts';
import { DEVICES_HELP, devicesCommand } from './devices.ts';
import { SEARCH_HELP, indexCommand, searchCommand } from './knowledge/cli.ts';
import { TIME_HELP, timeCommand } from './company/time-cli.ts';
import { hrCommand } from './company/leave-cli.ts';
import { meCommand } from './company/me-cli.ts';
import { BOARD_HELP, boardCommand } from './board/cli.ts';
import { ghCli } from './git/github.ts';
import { feedbackCommand } from './feedback.ts';
import { environment, localFeedback } from './feedback-local.ts';
import { FEEDBACK_URL } from '../ui/brand.ts';
import { architectCommand } from './architect.ts';
import { runsCommand } from './runs/cli.ts';
import { starterFor } from './runs/start.ts';
import { WorkStore } from './work/store.ts';
import { RunStore } from './runs/store.ts';
import { watchCommand } from './watch-cli.ts';
import { DEV_HELP, devCommand, devCommands } from './devenv.ts';
import { trustCommand } from './trust.ts';
import { runCompany } from './company/cli.ts';
import { PARTS, runCompanySetup } from './company/setup.ts';
import { rulesCommand } from './agentpane/rules-cli.ts';
import { deliverCommand } from './delivery/cli.ts';
import { qaCommand } from './qa/cli.ts';
import { messageCommand } from './messages/cli.ts';
import { copyText } from '../ui/clipboard.ts';
import { socialCommand } from './social/cli.ts';
import { siteCommand } from './site/cli.ts';
import { hubCommand } from './hub/cli.ts';
import { chatCommand } from './chat/cli.ts';
import { hostCommand } from './host/cli.ts';
import { switchCommand } from './company/scopes-cli.ts';
import { inboxCommand, roleCommand } from './roles/cli.ts';
import { STORAGE_HELP, storageCommand } from './storage/cli.ts';
import { RELIABILITY_HELP, reliabilityCommand } from './reliability.ts';
import { renderRoles, roleReliability } from './roles/reliability.ts';
import { storeAt } from './roles/service.ts';
import { SYNC_HELP, syncCommand } from './devicesync/cli.ts';
import { RISK_HELP, riskCommand } from './risk.ts';
import { CHANGES_HELP, changesCommand } from './changes.ts';
import { RUNPLAN_HELP, runPlanCommand } from './runplan.ts';
import { VERIFICATION_HELP, treeKey, verificationCommand } from './verification.ts';
import { PERF_HELP, NO_BROWSER, analyze, capture, commandAgent, findBrowser } from './perf/capture.ts';
import { STARTER_HELP, starterCommand } from './starter.ts';
import { dataHome, workspacePaths } from './paths.ts';
import { detectInstall } from './install-method.ts';
import { discoverProjects } from './workspace.ts';
import { handTerminal, runInTerminal } from '../ui/attach.ts';
import { fileProgress } from './setup-progress.ts';
import { splash } from '../ui/splash.ts';
import { graphicsOnce, handOver } from '../ui/sixel.ts';
import { terminalProfile } from '../ui/profile.ts';
import { logoCheck } from '../ui/logo-check.ts';
import { paint, setColor } from '../ui/ansi.ts';
import { COMMANDS, execute, HELP } from '../ui/commands.ts';
import { completionScript } from '../ui/completion.ts';
import { writeShortcuts } from '../ui/shortcut.ts';
import { updateLine, upgradeCommand } from './upgrade.ts';
import { ASSET_ACTIONS, assetsCommand } from './assets/cli.ts';
import { checksCommand } from './standards/background.ts';
import { findStandardsRoot, runChecks } from './standards/checks.ts';
import { loadOptions } from './standards/options.ts';
import { onecrewEntry } from '../ui/engine.ts';
import { uninstall } from './uninstall.ts';
import { promptText, screenText } from '../ui/screen-text.ts';
import { scheduleCommand } from './schedule/cli.ts';
import { currentStyle, styleCommand } from './style.ts';
import { describeLayers } from './standards/layers.ts';
import { workflowCommand } from './workflows/cli.ts';
import { runConsole, runPiped } from '../ui/repl.ts';
import { callRepo, repoRoot } from './repo/api.ts';
import { REPO_VERBS, UsageError, runRepo } from './repo/commands.ts';
import { MODULE_VERBS, moduleInstalled, runInstalledModule, runModuleVerb } from './modules/cli.ts';
import { AGENTOPS_VERBS, runAgentOps } from './agentops/cli.ts';
import { AGENT_VERBS, runAgentVerb } from './agents/cli.ts';
import { AgentOpsStore } from './agentops/store.ts';
import type { ServiceControl } from './repo/commands.ts';
import { runHook } from './standards/hooks.ts';
import type { StatusView } from './protocol.ts';

const USAGE = `onecrew ${VERSION}: one terminal for every project, plus the business and digital assets around them

  onecrew                          the Home screen and project tabs (Esc leaves to the prompt; piped input runs commands)
  onecrew console                  the prompt only, without the screen
  onecrew deck                     the deck: every project live on one screen, with the prompt underneath
  onecrew deck shortcut [--all]    a double-click launcher for this folder
  onecrew <command> [args]         one command, e.g. onecrew start web, onecrew status --json, onecrew biz
  onecrew look [folder]            what a repository runs, how it is tested and what stands out; no setup, writes nothing (--html <file>)
  onecrew setup                    guided first-run setup: projects, companions, auto-start, checks, agents (--yes takes every default)
  onecrew init [options]           the same without questions, from flags (see onecrew init --help)
  onecrew projects [add|remove]    the runnable projects here; add one with its own start command (see onecrew projects --help)
  onecrew -C <dir> ...             act on the workspace that contains <dir>
  onecrew exec <project> -- <cmd>  run a command in a project's folder, for scripts
  onecrew logo                     what this terminal can draw, and the logo both ways
  onecrew terminal-profile         add a Windows Terminal profile with the product's logo (remove to undo)
  onecrew completion <shell>       print tab completion for onecrew (bash, zsh, powershell)

${HELP}

  onecrew login                    link this terminal to your onecrew account (sync, share links, paid modules)
  onecrew license [status|refresh|sign-out]  the account and paid modules on this machine
  onecrew modules [list|sync|trust|add]      built-in, paid and outside modules (see onecrew modules help)
  onecrew agent [use <provider> [cli|apikey|later]]     Claude Code, Gemini CLI, OpenAI Codex: installed?, key set?, which one this workspace uses
  onecrew account [list|discover|add|login|disable|...]   agent accounts; the one with room is chosen for you
  onecrew agent review [--by claude|codex|gemini]         another agent reads your changes without editing them
  onecrew models [prefer|preset|reset|kinds|mode|explain]  which model plans, builds and reviews (usage kpi, usage audit)
  onecrew insights [name]                                 leftovers, silenced warnings, skipped tests, env, hotspots, size
  onecrew workflow [suggest|start|next|run|approve]       ready-made ways of working, with the points where you decide
  onecrew runs [list|show|plan|link|timeline|tool|events|cancel|platform]        agent runs: state, history, cancel; platform: what ran on ours
  onecrew capacity [show|record|install-statusline]       usage windows per account and which account to use next
  onecrew route [--kind k --files n --risk --model m]     which model a piece of work gets, and why
  onecrew dispatch "<task>" [--account auto|id]           run work; it continues on another account when a limit stops it
  onecrew queue [list|add|cancel|tick|watch]              work waiting for a time or a window reset
  onecrew usage [report|dashboard|import|storage|sync]    usage by provider, model, account, task, session, user
  onecrew packet "<goal>" [--out file]                    a handoff packet from git facts, to continue on another machine or in a cloud session
  onecrew <module> [command]       run a module's command; with no command, list them (verify, budget, fleet, reports, ...)
  onecrew assets init|export|video   make a logo, icons, social images and a video from a name and a colour
  onecrew monitor [otel|stop]      the usage dashboard (or telemetry receiver) as a background job
  onecrew upgrade [--check] [--to <version>] [--back] [--checks on|off]   update OneCrew OS, or only look; go to a version, or back
  onecrew checks start|status|wait   slow checks in the background while work goes on
  onecrew schedule [add|run|install|export github]   checks that run on their own, on a schedule, and file what they find
  onecrew board [reconcile]       what the project board is missing, from pull requests and checks; reads only
  onecrew style [concise|balanced|explain|learn]   how coding agents answer you (--here, --shared); balanced is the default
  onecrew files | doctor        what was added to this repository; whether agents are told about it
  onecrew hook <name>              the Claude Code hook entry points (installed by the standards kit; reads the payload on stdin)`;

const INIT_HELP = `onecrew init [options]   run in the code repository (the workspace root)

Companions are found automatically: a sibling <name>-business / -visuals / -website repository (shorter name
prefixes and the aliases internal, company, hq, brand, site are tried too, so my-app-api finds my-app-internal),
else a business/, visuals/ or website/ folder inside this repository, plain or grouped under apps/ - whichever
this repository already uses.

  --business <path>  --visuals <path>  --website <path>   use these paths (--company-os <path> is --business)
  --company <name>  --product <name>                       the company this product belongs to (its owner is read from the git remote),
                                                           and the product's folder name in the company OS: <company OS>/products/<product>/
  --no-company                                             (setup only) this is not part of a company
  --rename-company-os                                      (init only) rename the business folder, and its GitHub repository, to <company>-os;
                                                           shows the plan, and does it only with --confirm-rename
  --business-name <name> (same for visuals, website)       create or find it under this name instead of the default
  --single-repo                                            keep companions as folders inside this repository
  --no-business  --no-visuals  --no-website                this workspace has none
  --create                                                 create companions that do not exist yet
  --defaults a,b                                           what start/restart take with no project named
  --check-command "<command>"                              what check runs (e.g. "python -m tools.check")
  --standards minimal|standard|strict|skip                 (setup only) the standards kit preset; --yes alone leaves the kit out`;

/** Console commands; a module can never take one of these names over. */
const CONSOLE_VERBS = new Set(['status', 'deck', 'dash', 'up', 'start', 'debug', 'stop', 'restart', 'rebuild', 'test', 'lint', 'build', 'format', 'task', 'tasks', 'check', 'reload', 'send', 'scripts', 'run', 'logs', 'mute', 'unmute', 'open', 'cleanup', 'wait', 'projects', 'repos', 'config', 'daemon', 'down', 'biz', 'assets', 'help', 'quit', 'exit', 'init', 'setup', 'hook', 'monitor', 'upgrade', 'checks', 'schedule', 'style', 'workflow', 'workflows', 'models', 'clear', 'cls', 'jobs', '/', 'ui', 'console', 'plan', 'copy', 'free', 'ports', 'use', 'cd', 'uninstall']);

async function main(argv: string[]): Promise<number> {
  const args = [...argv];
  let json = false;
  let dir: string | undefined;
  for (let i = 0; i < args.length; ) {
    const a = args[i];
    if (a === '--json') { json = true; args.splice(i, 1); }
    else if (a === '--no-color') { setColor(false); args.splice(i, 1); }
    else if ((a === '-C' || a === '--workspace') && args[i + 1]) { dir = args[i + 1]; args.splice(i, 2); }
    else i++;
  }
  // `list projects` is the same list as `projects list`.
  if (args[0] === 'list' && args[1] === 'projects') args.splice(0, 2, 'projects', 'list');
  // Asking what a command does never runs it.
  const help = helpRequest(args, USAGE, true);
  if (help && 'lines' in help) { console.log(help.lines.join('\n')); return 0; }
  if (help) { await dispatch(help.args, dir, false); return 0; }
  return dispatch(args, dir, json);
}

async function dispatch(args: string[], dir: string | undefined, json: boolean): Promise<number> {
  const verb = args[0];
  if (verb === '--version' || verb === '-v' || verb === 'version') { console.log(VERSION); return 0; }
  if (verb === 'exec') return execInProject(args.slice(1), dir ?? process.cwd());
  if (verb === 'logo') { await logoCheck(); return 0; }
  if (verb === 'terminal-profile') {
    for (const line of terminalProfile(args.slice(1), process.env, process.platform, findWorkspaceRoot(process.cwd()) ?? process.cwd())) console.log(line);
    return 0;
  }
  if (verb === 'completion') {
    try { console.log(completionScript(args[1] ?? '', COMMANDS)); return 0; }
    catch (err) { console.error((err as Error).message); return 2; }
  }
  if (verb === 'clear' || verb === 'cls') { process.stdout.write('\u001b[2J\u001b[H'); return 0; }
  if (verb === '--help' || verb === '-h' || (verb === 'help' && args.length === 1)) { console.log(everydayHelp({ shell: true, company: keepsCompany(findWorkspaceRoot(process.cwd())) })); return 0; }
  if (verb === 'help' && args[1] === 'advanced' && args.length === 2) { console.log(USAGE); return 0; }

  const cwd = process.cwd();
  if (verb === 'checks') {
    const at = findStandardsRoot(resolve(dir ?? cwd));
    return checksCommand(at ?? resolve(dir ?? cwd), at ? loadOptions(at) : null, args.slice(1), onecrewEntry(), (t) => console.log(t));
  }
  if (verb === 'look') return lookCommand(args.slice(1), resolve(dir ?? cwd), (t) => console.log(t), json);
  if (verb === 'style') return styleCommand(args.slice(1), resolve(dir ?? cwd), (t) => console.log(t), json);
  if (verb === 'standards' && args[1] === 'layers') {
    const from = resolve(dir ?? cwd);
    for (const line of describeLayers(repoRoot(from), from)) console.log(line);
    console.log(`  response style here: ${currentStyle(from).style.id} (${currentStyle(from).from})`);
    return 0;
  }
  if (verb === 'workflow' || verb === 'workflows') {
    const from = resolve(dir ?? cwd);
    return workflowCommand(args.slice(1), repoRoot(from), from, { out: (t) => console.log(t) }, json);
  }
  if (verb === 'schedule') return scheduleCommand(args.slice(1), dir ?? cwd, { out: (t) => console.log(t), onecrew: [process.execPath, onecrewEntry()], json });
  if (verb === 'assets' && ASSET_ACTIONS.includes(args[1] ?? '')) return assetsCommand(dir ?? cwd, args.slice(1), (t) => console.log(t));
  if (verb === 'upgrade') return upgradeCommand(args.slice(1), (t) => console.log(t));
  if (verb === 'init') return init(args.slice(1), dir ?? cwd, cwd, json);
  if (verb === 'feedback') {
    const read = (p: string): string => readFileSync(resolve(dir ?? cwd, p), 'utf8');
    const env = () => { const product = resolve(dirname(onecrewEntry()), '..'); return environment(VERSION, detectInstall(product, existsSync(resolve(product, '.git'))).method); };
    const r = localFeedback(args.slice(1), { home: dataHome(), form: FEEDBACK_URL, env, read }) ?? feedbackCommand(args.slice(1), read);
    for (const line of r.lines) (r.code ? console.error : console.log)(line);
    return r.code;
  }
  if (verb === 'architect') {
    const from = resolve(dir ?? cwd);
    try { return architectCommand(args.slice(1), repoRoot(from)); } catch (err) { console.error(paint((err as Error).message, 'red')); return 1; }
  }
  if (verb === 'starter') {
    if (args[1] === '--help' || args[1] === '-h') { console.log(STARTER_HELP); return 0; }
    const from = resolve(dir ?? cwd);
    const r = starterCommand(args.slice(1), findWorkspaceRoot(from) ?? from);
    for (const line of r.lines) (r.code ? console.error : console.log)(line);
    return r.code;
  }
  if (verb === 'verification') {
    if (args[1] === '--help' || args[1] === '-h') { console.log(VERIFICATION_HELP); return 0; }
    const from = resolve(dir ?? cwd);
    const root = findWorkspaceRoot(from) ?? from;
    const std = findStandardsRoot(root) ?? root;
    const o = loadOptions(std);
    if (!o) { console.error('No standards are set up here, so there are no checks to run. Run: onecrew setup'); return 1; }
    return verificationCommand(args.slice(1), join(workspacePaths(root).dir, 'verification.jsonl'), { run: (tier) => runChecks(std, o, { tier }), key: () => treeKey(std) }, (t) => console.log(t));
  }
  if (verb === 'runplan') {
    if (args[1] === '--help' || args[1] === '-h') { console.log(RUNPLAN_HELP); return 0; }
    const from = resolve(dir ?? cwd);
    const root = findWorkspaceRoot(from) ?? from;
    return runPlanCommand(args.slice(1), join(workspacePaths(root).dir, 'runplans'), (t) => console.log(t));
  }
  if (verb === 'changes') {
    if (args[1] === '--help' || args[1] === '-h') { console.log(CHANGES_HELP); return 0; }
    const from = resolve(dir ?? cwd);
    const root = findWorkspaceRoot(from) ?? from;
    return changesCommand(args.slice(1), root, workspacePaths(root).dir, (t) => console.log(t));
  }
  if (verb === 'sync') {
    // The sync module moves a repository's work state with push, pull and status; the rest is personal state, here.
    if (['push', 'pull', 'status'].includes(args[1] ?? '')) return runInstalledModule(args, json, VERSION);
    if (args[1] === '--help' || args[1] === '-h') { console.log(SYNC_HELP); return 0; }
    return syncCommand(args.slice(1), dataHome(), (t) => console.log(t));
  }
  if (verb === 'reliability') {
    if (args[1] === '--help' || args[1] === '-h') { console.log(RELIABILITY_HELP); return 0; }
    if (args[1] === 'roles') {
      const s = storeAt({ root: findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd) });
      const rows = roleReliability(s.runs(), s.items());
      console.log(json ? JSON.stringify(rows, null, 2) : renderRoles(rows).join('\n'));
      return 0;
    }
    // Local to this computer, next to the usage ledger; never synced.
    return reliabilityCommand(args.slice(1), join(new AgentOpsStore().home, 'reliability.jsonl'), (t) => console.log(t));
  }
  if (verb === 'risk') {
    if (args[1] === '--help' || args[1] === '-h') { console.log(RISK_HELP); return 0; }
    // The record is user-level, next to the other agent state, because the runner writes it.
    return riskCommand(args.slice(1), join(new AgentOpsStore().home, 'approvals.jsonl'), (t) => console.log(t));
  }
  if (verb === 'storage') {
    if (args[1] === '--help' || args[1] === '-h') { console.log(STORAGE_HELP); return 0; }
    return storageCommand(args.slice(1), (t) => console.log(t));
  }
  if (verb === 'trust') {
    const from = resolve(dir ?? cwd);
    const root = findStandardsRoot(from) ?? repoRoot(from);
    const t = process.stdin.isTTY ? terminalIO() : null;
    try { return await trustCommand(args.slice(1), root, loadOptions(root), devCommands(root), { out: (x) => console.log(x), ask: t ? (q) => t.ask(q, 'trust') : null }); } finally { t?.close(); }
  }
  if (verb === 'dev') {
    if (args[1] === '--help' || args[1] === '-h') { console.log(DEV_HELP); return 0; }
    const from = resolve(dir ?? cwd);
    return devCommand(args.slice(1), findWorkspaceRoot(from) ?? from, (t) => console.log(t));
  }
  if (verb === 'runs') {
    const from = resolve(dir ?? cwd);
    const root = findWorkspaceRoot(from) ?? from;
    return runsCommand(args.slice(1), { out: (t) => console.log(t), store: new RunStore(root), start: starterFor(root), hasItem: (id) => Boolean(new WorkStore(root).load().items[id]) });
  }
  if (verb === 'watch') {
    const from = resolve(dir ?? cwd);
    const root = findWorkspaceRoot(from) ?? from;
    return watchCommand(args.slice(1), {
      file: join(workspacePaths(root).dir, 'watch.json'),
      out: (t) => console.log(t),
      scan: async () => { const c = await Client.open(root); try { return await c.call<{ added: number; paused: boolean }>('watchScan'); } finally { c.close(); } },
    });
  }
  if (verb === 'perf') {
    const flag = (n: string): string | undefined => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1]; };
    const target = args[2] && !args[2].startsWith('-') ? args[2] : undefined;
    try {
      if (args[1] === 'capture' && target) {
        const browser = findBrowser();
        if (!browser) { console.error(NO_BROWSER); return 1; }
        const out = resolve(dir ?? cwd, flag('--out') ?? join('.onecrew', 'perf', new Date().toISOString().replace(/[:.]/g, '-')));
        const r = await capture({ url: target, out, browser });
        console.log(`captured ${r.url} into ${out}`);
        for (const a of r.artifacts) console.log(`  ${a.name}  ${a.sha256.slice(0, 12)}  ${a.bytes} bytes`);
        for (const q of r.summary.slowestRequests) console.log(`  slow request  ${q.ms} ms  ${q.url}`);
        for (const t of r.summary.largestTasks) console.log(`  long task     ${t.ms} ms at ${t.at} ms`);
        console.log(r.note);
        return 0;
      }
      if (args[1] === 'analyze' && target && flag('--agent')) {
        const r = await analyze(resolve(dir ?? cwd, target), commandAgent(flag('--agent')!));
        console.log(`analysis saved to ${r.path} (advisory until you verify it)`);
        return 0;
      }
    } catch (err) { console.error(paint((err as Error).message, 'red')); return 1; }
    console.log(PERF_HELP);
    return args[1] ? 2 : 0;
  }
  if (verb === 'search' || verb === 'index') {
    if (args[1] === '--help' || args[1] === '-h') { console.log(SEARCH_HELP); return 0; }
    const from = resolve(dir ?? cwd);
    const at = findWorkspaceRoot(from) ?? from;
    const r = verb === 'search' ? searchCommand(json ? [...args.slice(1), '--json'] : args.slice(1), at) : indexCommand(json ? [...args.slice(1), '--json'] : args.slice(1), at);
    for (const line of r.lines) (r.code ? console.error : console.log)(line);
    return r.code;
  }
  if (verb === 'clockin' || verb === 'clockout' || verb === 'timesheet') {
    if (args[1] === '--help' || args[1] === '-h') { console.log(TIME_HELP); return 0; }
    const from = resolve(dir ?? cwd);
    const r = timeCommand(verb, json ? [...args.slice(1), '--json'] : args.slice(1), findWorkspaceRoot(from) ?? from);
    for (const line of r.lines) (r.code ? console.error : console.log)(line);
    return r.code;
  }
  if (verb === 'hr' || verb === 'me') {
    const from = resolve(dir ?? cwd);
    const r = (verb === 'hr' ? hrCommand : meCommand)(json ? [...args.slice(1), '--json'] : args.slice(1), findWorkspaceRoot(from) ?? from);
    for (const line of r.lines) (r.code ? console.error : console.log)(line);
    return r.code;
  }
  if (verb === 'devices') {
    if (args[1] === '--help' || args[1] === '-h') { console.log(DEVICES_HELP); return 0; }
    const from = resolve(dir ?? cwd);
    const r = devicesCommand(args.slice(1), findWorkspaceRoot(from) ?? from);
    for (const line of r.lines) (r.code ? console.error : console.log)(line);
    return r.code;
  }
  if (verb === 'board') {
    if (args[1] === '--help' || args[1] === '-h') { console.log(BOARD_HELP); return 0; }
    const from = resolve(dir ?? cwd);
    const r = boardCommand(args.slice(1), findWorkspaceRoot(from) ?? from, { gh: ghCli });
    for (const line of r.lines) (r.code ? console.error : console.log)(line);
    return r.code;
  }
  if (verb === 'projects' && (!args[1] || ['add', 'remove', 'rename', 'list', '--help', '-h'].includes(args[1]))) {
    if (args[1] === '--help' || args[1] === '-h') { console.log(PROJECTS_HELP); return 0; }
    const from = resolve(dir ?? cwd);
    const root = findWorkspaceRoot(from) ?? from;
    try {
      const r = await projectsCommand(args.slice(1), root, from, json);
      for (const line of r.lines) console.log(line);
      if (r.changed) {
        // A running daemon picks the new project up at once; without one, it reads the settings when it starts.
        try {
          const c = await Client.open(root, { autostart: false });
          await c.call('reloadConfig');
          c.close();
        } catch { /* no daemon running */ }
      }
      return 0;
    } catch (err) {
      console.error(paint((err as Error).message, 'red'));
      return 1;
    }
  }
  if (verb === 'uninstall') {
    const from = resolve(dir ?? cwd);
    const terminal = process.stdin.isTTY && process.stdout.isTTY ? screenIO() : null;
    try {
      return await uninstall(args.slice(1), { root: repoRoot(from), workspace: findWorkspaceRoot(from) ?? from }, { out: (t) => (terminal ? terminal.say(t) : process.stdout.write(t + '\n')), ask: terminal ? (q) => terminal.ask(q, 'uninstall') : null });
    } catch (err) {
      process.stderr.write(paint((err as Error).message, 'red') + '\n');
      return 1;
    } finally { terminal?.close(); }
  }
  if (verb === 'setup') return setup(args.slice(1), dir ?? cwd, cwd);
  if (verb === 'role') return roleCommand(args.slice(1), findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd), (t) => process.stdout.write(t + '\n'));
  if (verb === 'inbox') return inboxCommand(args.slice(1), findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd), (t) => process.stdout.write(t + '\n'));
  if (verb === 'scope') return switchCommand(args.slice(1), findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd), (t) => process.stdout.write(t + '\n'));
  if (verb === 'chat') return chatCommand(args.slice(1), findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd), (t) => process.stdout.write(t + '\n'));
  // A company server's folder is the company repository itself, which may not exist yet.
  if (verb === 'host') return hostCommand(args.slice(1), resolve(dir ?? process.env.ONECREW_HOST_ROOT ?? findWorkspaceRoot(cwd) ?? cwd), (t) => process.stdout.write(t + '\n'));
  if (verb === 'hub') return hubCommand(args.slice(1), findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd), (t) => process.stdout.write(t + '\n'));
  if (verb === 'site') return siteCommand(args.slice(1), findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd), (t) => process.stdout.write(t + '\n'));
  if (verb === 'deliver') return deliverCommand(args.slice(1), findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd), (t) => process.stdout.write(t + '\n'));
  if (verb === 'qa') {
    const { services, close } = workspaceServices(dir ?? cwd);
    try { return await qaCommand(args.slice(1), findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd), { out: (t) => process.stdout.write(t + '\n'), ...(services ? { services } : {}) }); } finally { close(); }
  }
  if (verb === 'message') return messageCommand(args.slice(1), findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd), { out: (t) => process.stdout.write(t + '\n'), copy: copyText });
  if (verb === 'social') return socialCommand(args.slice(1), findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd), { out: (t) => process.stdout.write(t + '\n') });
  if (verb === 'rules') return rulesCommand(args.slice(1), findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd), dataHome(), (t) => process.stdout.write(t + '\n'));
  if (verb === 'company' && args[1] === 'setup') return companySetup(args.slice(2), findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd));
  if (verb === 'company') return runCompany(args.slice(1), findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd), (t) => process.stdout.write(t + '\n'));
  if (verb === 'kickstart') return kickstartCommand(args.slice(1), findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd), (t) => process.stdout.write(t + '\n'));
  if (verb === 'advise') { const t = process.stdin.isTTY ? terminalIO() : null; try { return await adviseCommand(args.slice(1), findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd), (x) => process.stdout.write(x + '\n'), t ? (q) => t.ask(q, 'advise') : null); } finally { t?.close(); } }
  if (verb === 'structure') return structureCommand(args.slice(1), findWorkspaceRoot(dir ?? cwd) ?? resolve(dir ?? cwd), (t) => process.stdout.write(t + '\n'));
  if (verb === 'docs') return docsCommand(args.slice(1), dir ?? cwd, (t) => process.stdout.write(t + '\n'), helpCommands(HELP));

  if (verb === 'hook') return hook(args[1] ?? '', dir ?? cwd);
  // `onecrew config models` is the model screen: the same as `onecrew models`.
  if (verb === 'config' && args[1] === 'models') {
    return runAgentOps(['models', ...args.slice(2), ...(dir ? ['--cwd', dir] : [])], json, { out: (t) => process.stdout.write(t + '\n'), err: (t) => process.stderr.write(t + '\n'), store: new AgentOpsStore(), now: Date.now });
  }
  if (verb && REPO_VERBS.has(verb)) return repo(args, dir ?? cwd, json);
  if (verb && MODULE_VERBS.has(verb)) return runModuleVerb(args, json, VERSION);
  if (verb && AGENT_VERBS.has(verb)) return runAgentVerb(args, json, dir ?? cwd, { out: (t) => process.stdout.write(t + '\n') });
  if (verb && AGENTOPS_VERBS.has(verb)) {
    return runAgentOps(args, json, { out: (t) => process.stdout.write(t + '\n'), err: (t) => process.stderr.write(t + '\n'), store: new AgentOpsStore(), now: Date.now });
  }
  if (verb && !CONSOLE_VERBS.has(verb) && moduleInstalled(verb)) return runInstalledModule(args, json, VERSION);

  const from = resolve(dir ?? process.env.ONECREW_WORKSPACE ?? cwd);
  const root = findWorkspaceRoot(from);
  if (verb === 'deck' && args[1] === 'shortcut') {
    for (const line of writeShortcuts(root ?? from, args.includes('--all'))) console.log(line);
    return 0;
  }
  // `onecrew deck --web [port]`: the same view in your browser, not a terminal; no terminal needed.
  const wantWeb = verb === 'deck' && args[1] !== 'shortcut' && (args.includes('--web') || args[1] === 'web');
  if (wantWeb) {
    const port = args.find((a, i) => i > 1 && !a.startsWith('-') && args[i - 1] !== 'shortcut');
    const numeric = port && !Number.isNaN(Number(port)) ? ` ${port}` : '';
    // `onecrew deck --web stop` stops instead of starting.
    const webAction = args.includes('stop') ? 'stop' : args.includes('status') ? 'status' : `start${numeric} --open`;
    const client = await Client.open(root ?? from);
    try {
      await execute(`ui ${webAction}`, { client, json, interactive: false, out: (t) => process.stdout.write(t + '\n'), ask: null });
      return 0;
    } catch (err) {
      process.stderr.write(paint((err as Error).message, 'red') + '\n');
      return 1;
    } finally { client.close(); }
  }
  if (verb === 'deck' && !process.stdin.isTTY) { console.error('onecrew deck needs a terminal; for scripts use: onecrew status --json or onecrew deck --web'); return 2; }
  if (!root) {
    if (!verb && process.stdin.isTTY) {
      console.log(`No workspace here yet (no folder with its own scripts above ${from}, and none registered).`);
      const io = terminalIO();
      const go = (await io.ask('Run the guided setup now? [Y/n] ', 'start')).trim().toLowerCase();
      io.close();
      if (go === '' || go.startsWith('y')) return setup([], from, cwd);
    }
    console.error(`No workspace here: no folder with a dev-run script above ${from}, and none registered.\nRun \`onecrew init\` in your code repository, or pass -C <dir>.`);
    return 2;
  }
  // A folder that was never set up has no standards, rules or companions. With nothing to run in it either, there is no
  // workspace to open; with projects in it the deck still works, and says plainly what is missing.
  if ((!verb || verb === 'deck' || verb === 'console') && !isSetUp(root)) {
    const note = `${root} has not been set up for onecrew, so standards, rules and companions are off. \`onecrew setup\` runs the guided setup; \`onecrew init\` takes the defaults.`;
    if (discoverProjects(root, {}).length === 0) { console.error(`${note}\nThere is nothing to run here yet either.`); return 2; }
    console.error(note);
  }
  const loading = (!verb || verb === 'deck') && process.stdin.isTTY;
  const loaded = loading ? splash(process.stdout, await graphicsOnce()) : () => undefined;
  const client = await Client.open(root).catch((err: Error) => { loaded(); throw err; });
  try {
    if (!verb || verb === 'deck' || verb === 'console') {
      if (process.stdin.isTTY) {
        const autoDash = loadConfig(workspacePaths(root).config).autoDash ?? true;
        const after = await runConsole(client, { autoDash, openDeck: verb !== 'console', ready: loaded });
        if (after !== 'relaunch') return 0;
        // A fresh start, as the first one: a new background service on the current code, which adopts what is running.
        // The service may be the thing that went away; then there is nothing to shut down.
        if (!client.closed) await shutdownDaemon(client, { stopServices: false });
        client.close();
        const graphics = await graphicsOnce();
        // The old process lets go of the keyboard entirely first: a read left open would take the new one's input.
        if (process.stdin.isTTY) process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdin.destroy();
        process.stdout.write('[0m[2J[H');
        splash(process.stdout, graphics, true);
        return spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, ONECREW_GRAPHICS: handOver(graphics) } }).status ?? 0;
      }
      return await runPiped(client, readFileSync(0, 'utf8'));
    }
    if (verb === 'logs' && (args.includes('-f') || args.includes('--follow'))) return await follow(client, args.filter((a) => a !== '-f' && a !== '--follow').slice(1));
    let failed = false;
    await execute(args.join(' '), {
      client, json, interactive: false,
      out: (t) => process.stdout.write(t + '\n'),
      ask: null,
      runAttached: process.stdin.isTTY && process.stdout.isTTY && !json
        ? (cmd, cmdArgs, at) => runInTerminal(cmd, cmdArgs, at, (t) => process.stderr.write(t + '\n'))
        : undefined,
    }).catch((err: Error) => { failed = true; process.stderr.write(paint(err.message, 'red') + '\n'); });
    return failed ? 1 : Number(process.exitCode ?? 0);
  } finally {
    loaded();
    client.close();
  }
}

/** `onecrew exec <project> -- <command>`: run it in that project's folder, attached, and exit with its code. */
function execInProject(args: string[], from: string): number {
  const [name, ...rest] = args;
  const command = (rest[0] === '--' ? rest.slice(1) : rest).join(' ');
  const root = findWorkspaceRoot(resolve(from));
  if (!name || !command) { console.error('usage: onecrew exec <project> -- <command>'); return 2; }
  if (!root) { console.error('no workspace here: run onecrew init in your code repository, or pass -C <dir>'); return 2; }
  const projects = discoverProjects(root, loadConfig(workspacePaths(root).config));
  const project = projects.find((p) => p.name === name);
  if (!project) { console.error(`unknown project '${name}'; known: ${projects.map((p) => p.name).join(', ')}`); return 2; }
  const r = spawnSync(command, { cwd: project.dir, shell: true, stdio: 'inherit' });
  if (r.error) console.error(`could not run: ${r.error.message}`);
  return r.status ?? 1;
}

/** Who is acting: ONECREW_SESSION / ONECREW_AGENT when a tool sets them; Claude Code (CLAUDECODE) and Gemini CLI (GEMINI_CLI)
 * are recognized by the variable each sets for the commands it runs. Codex sets no documented one: it passes ONECREW_AGENT. */
export function whoFromEnv(env: NodeJS.ProcessEnv = process.env): { session?: string; agent: string } {
  return { ...(env.ONECREW_SESSION ? { session: env.ONECREW_SESSION } : {}), agent: env.ONECREW_AGENT ?? (env.CLAUDECODE ? 'claude-code' : env.GEMINI_CLI ? 'gemini-cli' : 'human') };
}

async function hook(name: string, cwd: string): Promise<number> {
  const raw = process.stdin.isTTY ? '' : readFileSync(0, 'utf8');
  const r = await runHook(name, raw, process.env, cwd);
  if (r.stdout) process.stdout.write(r.stdout.endsWith('\n') ? r.stdout : r.stdout + '\n');
  if (r.stderr) process.stderr.write(r.stderr.endsWith('\n') ? r.stderr : r.stderr + '\n');
  return r.code;
}

/** Starts and stops the workspace's projects through the daemon, which is opened when it is first needed. */
function workspaceServices(cwd: string): { services: ServiceControl | null; close: () => void } {
  const workspace = findWorkspaceRoot(resolve(process.env.ONECREW_WORKSPACE ?? cwd));
  if (!workspace) return { services: null, close: () => undefined };
  let client: Client | undefined;
  const open = async (): Promise<Client> => (client ??= await Client.open(workspace));
  return {
    services: {
      running: async () => (await (await open()).call<StatusView>('status')).entries.filter((e) => e.state === 'running').map((e) => e.name),
      start: async (names) => { for (const project of names) await (await open()).call('start', { project, extra: [], env: process.env }); },
      stop: async (names) => { await (await open()).call('stop', { names }); },
    },
    close: () => client?.close(),
  };
}

/** The repository commands run in this process: no daemon, so they work in CI, git hooks and agent hooks. */
async function repo(args: string[], cwd: string, json: boolean): Promise<number> {
  const root = repoRoot(cwd);
  const io = process.stdin.isTTY && process.stdout.isTTY ? terminalIO() : null;
  const { services, close } = workspaceServices(cwd);
  try {
    return await runRepo(args, {
      call: <T>(method: string, params?: unknown) => callRepo(root, method, params) as Promise<T>,
      out: (t) => process.stdout.write(t + '\n'),
      json, cwd: root, who: whoFromEnv(), services,
      ask: io ? (q) => io.ask(q, 'repo') : null,
    });
  } catch (err) {
    process.stderr.write(paint((err as Error).message, 'red') + '\n');
    return err instanceof UsageError ? 2 : 1;
  } finally {
    io?.close();
    close();
  }
}

async function follow(client: Client, names: string[]): Promise<number> {
  const wanted = new Set(names);
  for (const n of names) for (const l of await client.call<string[]>('logs', { name: n, n: 40 })) process.stdout.write(`[${n}] ${l}\n`);
  client.onEvent((e) => {
    if (e.event === 'log' && (!wanted.size || wanted.has(e.name))) for (const l of e.lines) process.stdout.write(`[${e.name}] ${l}\n`);
  });
  await client.call('subscribe');
  await new Promise<void>((resolveDone) => { process.on('SIGINT', () => resolveDone()); client.onClose(() => resolveDone()); });
  return 0;
}

function initFlags(args: string[], root: string, cwd: string): InitOptions {
  const value = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const opts: InitOptions = { root, cwd, paths: {}, names: {}, skip: [], singleRepo: args.includes('--single-repo'), create: args.includes('--create') };
  for (const role of COMPANION_ROLES) {
    const p = value(`--${role}`);
    if (p) opts.paths[role] = p;
    const n = value(`--${role}-name`);
    if (n) opts.names[role] = n;
    if (args.includes(`--no-${role}`)) opts.skip.push(role as CompanionRole);
  }
  const os = value('--company-os');
  if (os) opts.paths.business = os;
  const company = value('--company');
  if (company) {
    const name = companyName(company);
    opts.company = { owner: remoteOf(root)?.owner ?? company, ...name };
  }
  const product = value('--product');
  if (product) opts.product = product;
  const d = value('--defaults');
  if (d) opts.defaults = d.split(',').map((s) => s.trim()).filter(Boolean);
  const cc = value('--check-command');
  if (cc) opts.checkCommand = cc;
  return opts;
}

function standardsFlag(args: string[]): { standards?: 'minimal' | 'standard' | 'strict' | 'skip' } {
  const i = args.indexOf('--standards');
  const v = i >= 0 ? args[i + 1] : undefined;
  if (v === undefined) return {};
  if (!['minimal', 'standard', 'strict', 'skip'].includes(v)) throw new Error('--standards is minimal, standard, strict or skip');
  return { standards: v as 'minimal' | 'standard' | 'strict' | 'skip' };
}

function terminalIO(): SetupIO & { close: () => void } {
  let waiting: ((err: Error) => void) | null = null;
  /** While another program has the terminal, this one's reader is closed on purpose: that is not leaving setup. */
  let handing = false;
  // Readline keeps Ctrl+C for itself and only pauses, which leaves a person with no way out of the questions.
  const leave = () => { if (waiting) { process.stdout.write('\n'); waiting(new Cancelled()); waiting = null; } };
  const open = () => {
    const r = createInterface({ input: process.stdin, output: process.stdout });
    r.on('SIGINT', () => { if (waiting) leave(); else if (!handing) process.exit(130); });
    r.on('close', () => { if (!handing) leave(); });
    return r;
  };
  let rl = open();
  return {
    say: (t) => console.log(t),
    ask: (q) => new Promise((resolveAsk, reject) => { waiting = reject; rl.question(q, (a) => { waiting = null; resolveAsk(a); }); }),
    // A program run from here (a sign-in screen) gets every key: a reader left open would take some of them, echo
    // them onto its screen, and end setup on the Ctrl+C that closes it.
    handOver: async <T>(body: () => Promise<T>): Promise<T> => {
      handing = true;
      rl.close();
      try { return await handTerminal(body); } finally { rl = open(); handing = false; }
    },
    close: () => rl.close(),
  };
}

/** The same, dressed for the screens of setup and uninstall. */
function screenIO(): SetupIO & { close: () => void } {
  const plain = terminalIO();
  return {
    say: (t) => plain.say(screenText(t, process.stdout.columns)),
    ask: (q, key) => plain.ask(promptText(q, process.stdout.columns), key),
    handOver: plain.handOver!,
    close: plain.close,
  };
}

async function setup(args: string[], root: string, cwd: string): Promise<number> {
  if (args.includes('--help') || args.includes('-h')) { console.log(INIT_HELP + '\n\nonecrew setup first asks whether this is one repository or a company. One repository takes three steps. --all goes through\nevery step; so does any flag above, which answers its step before it is asked. --yes takes every default.'); return 0; }
  const yes = args.includes('--yes') || args.includes('-y');
  if (!yes && !process.stdin.isTTY) { console.error('onecrew setup asks questions; run it in a terminal, or use --yes to take the defaults.'); return 2; }
  const flags = initFlags(args, root, cwd);
  const io = screenIO();
  // The answers of an unfinished run are kept for the folder setup starts from, so leaving by mistake loses nothing.
  const run = (...a: string[]): void => { console.log(`\n$ onecrew ${a.join(' ')}`); spawnSync(process.execPath, [onecrewEntry(), ...a], { cwd: root, stdio: 'inherit', windowsHide: true }); };
  const answering: SetupIO = yes ? { say: io.say, ask: async () => '' } : {
    ...io, progress: fileProgress(dataHome(), root),
    finish: (_root, f) => { if (f.start) run('start', f.start); if (f.check) run('standards', 'check'); },
  };
  // A flag about a company folder says that this is more than one repository, and `--all` says so outright.
  const whole = args.includes('--all') || flags.singleRepo || flags.create || flags.skip.length > 0 || Object.keys(flags.paths).length > 0 || Object.keys(flags.names).length > 0
    || !!flags.defaults || !!flags.checkCommand || args.includes('--standards') || !!flags.company || !!flags.product || args.includes('--no-company');
  try {
    const r = await runSetup(answering, {
      cwd: root, yes, ...(whole ? { scope: 'company' as const } : {}),
      preset: { paths: flags.paths, names: flags.names, skip: flags.skip, singleRepo: flags.singleRepo, create: flags.create || yes, ...(args.includes('--no-company') ? { company: null } : flags.company ? { company: flags.company } : {}), ...(flags.product ? { product: flags.product } : {}), ...(flags.defaults ? { defaults: flags.defaults } : {}), ...(flags.checkCommand ? { checkCommand: flags.checkCommand } : {}), ...standardsFlag(args) },
    });
    try {
      if (r) { const c = await Client.open(r.root, { autostart: false }); await c.call('reloadConfig'); c.close(); }
    } catch { /* no daemon yet */ }
    return r ? 0 : 1;
  } catch (err) {
    if (!(err instanceof Cancelled)) throw err;
    const kept = !yes && answering.progress?.load();
    console.log(kept ? 'Left setup. Nothing in your project was changed; your answers are kept. Run onecrew setup to go on or start over.' : 'Left setup. Nothing was saved.');
    return 130;
  } finally {
    io.close();
  }
}

/** `onecrew company setup`: Company OS in one guided pass, saved part by part. `--yes` only shows where each part stands. */
async function companySetup(args: string[], root: string): Promise<number> {
  const yes = args.includes('--yes') || args.includes('-y');
  if (!yes && !process.stdin.isTTY) { console.error('onecrew company setup asks questions; run it in a terminal, or use --yes to see where each part stands.'); return 2; }
  const at = args.indexOf('--part'), only = at < 0 ? undefined : Number(args[at + 1]);
  if (only !== undefined && !(Number.isInteger(only) && only >= 1 && only <= PARTS.length)) { console.error(`--part takes a number from 1 to ${PARTS.length}: ${PARTS.map((p, i) => `${i + 1} ${p}`).join('; ')}`); return 2; }
  const io = yes ? null : screenIO();
  try {
    await runCompanySetup(io ?? { say: (t) => console.log(t), ask: async () => '' }, { root, yes, ...(only && !yes ? { only } : {}) });
    return 0;
  } catch (err) {
    if (!(err instanceof Cancelled)) throw err;
    console.log('Left Company OS setup. The parts already done are kept.');
    return 130;
  } finally { io?.close(); }
}

async function init(args: string[], root: string, cwd: string, json: boolean): Promise<number> {
  if (args.includes('--help') || args.includes('-h')) { console.log(INIT_HELP); return 0; }
  const opts = initFlags(args, root, cwd);
  if (args.includes('--rename-company-os')) {
    const company = opts.company ?? loadConfig(workspacePaths(root).config).company;
    const at = opts.paths.business ? resolve(cwd, opts.paths.business) : guessCompanion(root, 'business').path;
    if (!company) { console.error(paint('--rename-company-os needs the company: pass --company <name>, or run onecrew setup first.', 'red')); return 2; }
    if (!at) { console.error(paint('--rename-company-os found no business folder to rename. Pass --business <path>.', 'red')); return 2; }
    const plan = planRename(at, companyOsName(company.slug));
    console.log(`Rename ${at} to ${plan.to}:`);
    plan.steps.forEach((t, i) => console.log(`  ${i + 1}. ${t}`));
    if (plan.problems.length) { console.error(paint(`Not renaming: ${plan.problems.join('; ')}`, 'red')); return 2; }
    if (!args.includes('--confirm-rename')) { console.log('Nothing was changed. Add --confirm-rename to do this.'); return 2; }
    opts.rename = plan;
    opts.paths.business = at;
    opts.company ??= company;
  }
  const r = initWorkspace(opts);
  if (r.rename) {
    for (const d of r.rename.done) console.log(`  done: ${d}`);
    if (r.rename.failed) { console.error(paint(`rename failed: ${r.rename.failed}`, 'red')); return 1; }
    for (const t of r.rename.remaining) console.log(`  still yours to do: ${t}`);
  }
  // A running daemon picks the new settings up immediately.
  try {
    const c = await Client.open(r.root, { autostart: false });
    await c.call('reloadConfig');
    c.close();
  } catch { /* no daemon yet: it reads the config when it starts */ }
  if (json) { console.log(JSON.stringify(r, null, 2)); return 0; }
  console.log(paint(`workspace ${r.root}`, 'cyan'));
  for (const c of r.companions) {
    console.log(`  ${c.role.padEnd(9)} ${c.path ?? 'none'}   ${paint(c.created ? 'created' : c.how, c.path ? 'darkgray' : 'yellow')}`);
  }
  const extras = r.config.extraProjects ?? [];
  if (extras.length) console.log(`  companions that run as projects: ${extras.map((e) => e.name).join(', ')}`);
  if (r.config.defaultProjects) console.log(`  default projects: ${r.config.defaultProjects.join(', ')}`);
  if (r.config.checkCommand) console.log(`  check: ${r.config.checkCommand}`);
  const terminal = process.stdin.isTTY ? terminalIO() : null;
  try { await offerStructure(r.root, (t) => console.log(t), terminal ? (q) => terminal.ask(q, 'structure') : null); } finally { terminal?.close(); }
  console.log(paint(`settings: ${r.configFile}
next: onecrew   (or onecrew status, onecrew biz, onecrew assets)`, 'darkgray'));
  return 0;
}

/**
 * Ends with this code: by itself when nothing is left to do, and at the latest after a moment. On Windows, Node crashes
 * when it is ended while a thread is still closing, as after a request to a server, and then the command reads as failed.
 */
function leave(code: number): void {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 100).unref();
}
main(process.argv.slice(2)).then((code) => {
  const verb = process.argv[2] ?? 'deck';
  const line = ['deck', 'hook', 'upgrade', 'host'].includes(verb) ? undefined : updateLine(process);
  if (line) console.error(line);
  leave(code);
}, (err: Error) => { console.error(paint(err.message, 'red')); leave(1); });
