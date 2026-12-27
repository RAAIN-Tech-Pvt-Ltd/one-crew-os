/**
 * The command language, shared by the interactive console, one-shot `onecrew <command>` and the dash.
 * Every command is a thin call into the engine (the daemon); this file only parses and prints.
 */
import { VERSION } from '../core/daemon/supervisor.ts';
import { errorLines } from '../core/daemon/reason.ts';
import { fixLine, hintsFor } from './hints.ts';
import { RANGE_ENV, rangeFrom } from '../core/port-range.ts';
import { currentPerson } from '../core/tenancy.ts';
import { CONFIG_KEYS } from '../core/workspace.ts';
import { services } from './project-side.ts';
import { discoverServices } from '../core/services/discover.ts';
import { linesOf, splitTarget } from '../core/services/streams.ts';
import { Client } from '../core/daemon/client.ts';
import type { ServiceControl } from '../core/repo/commands.ts';
import type { EntryView, StatusView } from '../core/protocol.ts';
import type { WebInfo } from '../web/server.ts';
import type { ProductSummary, Finding } from '../core/business/docs.ts';
import type { ScriptDef } from '../core/scripts.ts';
import { detectCommands, suggestCommands, type Suggestion } from '../core/toolchain.ts';
import type { AssetInventory } from '../core/business/assets.ts';
import { buildCommand } from '../core/contract.ts';
import { execFile, spawn } from 'node:child_process';
import { onecrewEntry } from '../core/entry.ts';
import { paint } from './ansi.ts';
import { ASSET_ACTIONS, assetsCommand } from '../core/assets/cli.ts';
import { docsCommand, helpCommands } from '../core/docs.ts';
import { adviseCommand, structureCommand } from '../core/structure/cli.ts';
import { runCompany } from '../core/company/cli.ts';
import { siteCommand } from '../core/site/cli.ts';
import { hubCommand } from '../core/hub/cli.ts';
import { chatCommand } from '../core/chat/cli.ts';
import { ghAsync } from '../core/host/github-work.ts';
import { hostCommand } from '../core/host/cli.ts';
import { rulesCommand } from '../core/agentpane/rules-cli.ts';
import { deliverCommand } from '../core/delivery/cli.ts';
import { qaCommand } from '../core/qa/cli.ts';
import { QaRuns } from '../core/qa/runs.ts';
import { messageCommand } from '../core/messages/cli.ts';
import { socialCommand } from '../core/social/cli.ts';
import { switchCommand } from '../core/company/scopes-cli.ts';
import { dataHome } from '../core/paths.ts';
import { inboxCommand, roleCommand } from '../core/roles/cli.ts';
import { lookCommand } from '../core/look.ts';
import { kickstartCommand } from '../core/kickstart/kickstart.ts';
import { moduleInstalled } from '../core/modules/cli.ts';
import { ENGINE_VERBS, monitor, runEngine } from './engine.ts';
import { mistyped } from '../core/help.ts';
import { helpRequest } from './command-help.ts';
import { suggest } from './editor.ts';
import { card, colorOf, gitLine, jobLines, render, reposLines, table } from './format.ts';
import { age } from './format.ts';
import { currentSession } from '../core/work/brief.ts';
import { repoRoot } from '../core/repo/api.ts';
import { readSchedule, lastRuns } from '../core/schedule/run.ts';
import { listBackground, pauseSchedule, type BackgroundEntry } from '../core/background.ts';
import { nextTheme, readTheme, saveTheme, THEMES } from './theme.ts';
import { GIT_HELP, QUALITY_HELP, REPO_VERBS, runRepo, tokenize, WORK_HELP } from '../core/repo/commands.ts';
import { applyScope, use, type Scope } from './scope.ts';
import { copyText } from './clipboard.ts';
import { holdersOf, portsIn, valid } from '../core/ports.ts';
import { killTree } from '../core/proc.ts';
import { everydayHelp, keepsCompany } from './everyday.ts';
import { projectsCommand } from '../core/projects.ts';
import { devicesCommand } from '../core/devices.ts';
import { indexCommand, searchCommand } from '../core/knowledge/cli.ts';
import { runDay } from '../core/company/day.ts';
import { boardCommand } from '../core/board/cli.ts';
import { ghCli } from '../core/git/github.ts';

export interface Ctx {
  client: Client;
  out: (text: string) => void;
  interactive: boolean;
  json: boolean;
  /** Ask the user a question; null when nobody can answer (piped input, one-shot without a TTY). */
  ask: ((question: string) => Promise<string>) | null;
  /** Called after `start` in the console, so it can open the deck. */
  onStarted?: () => void;
  /** Runs a project's own launcher attached to this terminal (`open`). */
  runAttached?: (cmd: string, args: string[], cwd: string) => Promise<void>;
  quit?: () => void;
  /** The active project of a console or deck session; absent for one-shot and piped commands. */
  scope?: Scope;
  /** Puts text on the clipboard and names what did it. The system clipboard unless a test replaces it. */
  copy?: (text: string) => Promise<string>;
  /** How long a start is watched for an early end, in milliseconds. */
  settleMs?: number;
  browse?: (url: string) => void;
}

export const COMMANDS = [
  'status', 'deck', 'dash', 'up', 'start', 'debug', 'run', 'scripts', 'commands', 'stop', 'restart', 'rebuild', 'test', 'lint', 'build', 'format', 'task', 'tasks',
  'check', 'reload', 'send', 'logs', 'mute', 'unmute', 'open', 'cleanup', 'wait', 'projects', 'repos', 'config', 'daemon',
  'down', 'uninstall', 'use', 'cd', 'sh', 'rename', 'copy', 'free', 'ports', 'folder', 'editor', 'terminal', 'shell', 'theme', 'plan', 'usage', 'sync', 'capacity', 'capabilities', 'account', 'biz', 'docs', 'look', 'trust', 'structure', 'advise', 'kickstart', 'company', 'rules', 'deliver', 'message', 'social', 'qa', 'site', 'hub', 'host', 'chat', 'scope', 'role', 'inbox', 'assets', 'help', 'quit', 'exit', 'monitor', 'clear', 'cls', 'jobs', 'devices', 'board', 'search', 'index', 'ask', 'history', 'clockin', 'clockout', 'timesheet', 'hr', 'me', '/', 'ui', 'setup', 'init', 'architect', 'changes', 'dev', 'feedback', 'perf', 'reliability', 'risk', 'runplan', 'starter', 'storage', 'verification', 'watch', 'runs', ...REPO_VERBS, ...ENGINE_VERBS,
];

/** Starts and stops projects as the person would, for a command that needs some running. */
const servicesOf = (ctx: Ctx): ServiceControl => ({
  running: async () => (await status(ctx.client)).entries.filter((e) => e.state === 'running').map((e) => e.name),
  start: async (names) => { const s = await status(ctx.client); const begun: string[] = []; for (const n of names) if (await startOne(ctx, s, n, s.startOptions[n] ?? []) === 'started') begun.push(n); await settle(ctx, begun); },
  stop: async (names) => { await ctx.client.call('stop', { names }); },
});

const ENV = () => ({ ...process.env });
const WORDS: ReadonlySet<string> = new Set(COMMANDS);

/** Inside the product the name is optional: `onecrew start` and `start` are the same command. */
export function bare(line: string): string {
  // Near misses of the product's name are the name too: `oncrew start` runs `start`.
  return line.trim().replace(/^(?:onecrew|oncrew|onecrw|onecew)(?:\s+|$)/i, '');
}

/**
 * Output shown inside the product names commands as they are typed there, without the program's name. A command meant
 * for another terminal keeps it, as does a quoted example of the name itself.
 */
export function insideText(text: string): string {
  return text.replace(/(?<!(?:in a (?:terminal|shell): |"))\bonecrew (?=([a-z][a-z-]*))/g, (all: string, verb: string) => (WORDS.has(verb) ? '' : all));
}

/** Opens an address that the project declared or printed: what is typed after its name only picks one of them. */
async function openAddress(ctx: Ctx, name: string, wanted: string | undefined, on: boolean): Promise<void> {
  const declared = await ctx.client.call<{ label: string; url: string }[]>('links', { project: name }).catch(() => []);
  const printed = services(declared.map((l) => `${l.label} ${l.url}`), await ctx.client.call<string[]>('logs', { name, n: 2000 }).catch(() => []));
  const found = wanted ? printed.find((s) => s.url === wanted || s.url.includes(wanted)) : printed[0];
  if (!on && !found) return ctx.out(`${name} is not running. Start it, then open it in your browser: start ${name}, then open ${name}`);
  if (!found) return ctx.out(printed.length ? `${name} has no address '${wanted}'; it has: ${printed.map((s) => s.url).join('  ')}` : `${name} has declared or printed no local address yet`);
  const { openBrowser } = await import('./engine.ts');
  (ctx.browse ?? openBrowser)(found.url);
  ctx.out(`opening ${found.url} in your browser${on ? '' : `; ${name} is not running from here`}`);
}

/** Ends the background service. In a shell it is gone when this returns; the screen leaves by itself, so it does not wait. */
const endService = <T>(ctx: Ctx, how: { stopServices?: boolean; endSession?: boolean; keepWeb?: boolean }): Promise<T> => (ctx.interactive ? ctx.client.call<T>('shutdown', how) : ctx.client.shutdown<T>(how));

export async function execute(typed: string, ctx: Ctx): Promise<void> {
  let line = bare(typed);
  // Asking what a command does never runs it.
  const help = helpRequest(tokenize(line.trim()), HELP, false);
  if (help && 'lines' in help) return ctx.out(help.lines.join('\n'));
  if (help) line = help.args.join(' ');
  else { const slip = mistyped(tokenize(line.trim()), HELP); if (slip) throw new Error(slip); }
  if (ctx.scope?.active && /^\S+/.test(line)) line = applyScope(line, ctx.scope, await status(ctx.client));
  const words = line.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return;
  // `rename web storefront` is short for `projects rename web storefront`.
  if (words[0]?.toLowerCase() === 'rename') return execute(['projects', 'rename', ...words.slice(1)].join(' '), ctx);
  // `list projects` is the same as `projects`.
  if (words[0]?.toLowerCase() === 'list' && words[1]?.toLowerCase() === 'projects') return execute(['projects', ...words.slice(2)].join(' '), ctx);
  const verb = (words[0] ?? '').toLowerCase();
  const rest = words.slice(1);
  const c = ctx.client;
  const say = ctx.out;

  // `!npm ci` and `sh npm ci`: any command, in the active project's folder, as a job. The text is passed on as typed.
  if (line.startsWith('!') || verb === 'sh') return shell(ctx, line.replace(/^(?:!|sh(?:\s+|$))/i, '').trim());

  if (ENGINE_VERBS.has(verb)) return runEngine(ctx, tokenize(line.trim()));
  if (verb === 'monitor') return monitor(ctx, rest);
  if (REPO_VERBS.has(verb)) {
    // The repository commands, served by the daemon's engine on the workspace root.
    const words = tokenize(line.trim());
    const code = await runRepo([verb, ...words.slice(1)], {
      call: (method, params) => c.call(method, params),
      out: say, json: ctx.json, ask: ctx.ask, cwd: c.root,
      who: { session: process.env.ONECREW_SESSION ?? currentSession(c.root), agent: process.env.ONECREW_AGENT ?? 'human' },
      services: servicesOf(ctx),
    });
    if (code !== 0 && !ctx.interactive) throw new Error(`${verb} reported a failure (exit ${code}). Its output above says why; run ${verb} again once that is fixed`);
    return;
  }
  switch (verb) {
    case 'status': return showStatus(ctx, rest.includes('--json'));
    case 'jobs': return jobsCmd(ctx, rest);
    case 'devices': {
      const r = devicesCommand(ctx.json && !rest.includes('--json') ? [...rest, '--json'] : rest, c.root);
      for (const l of r.lines) say(l);
      if (r.code !== 0 && !ctx.interactive) throw new Error('devices reported a problem (exit 1). Its output above says what; Try: devices --json for the full list');
      return;
    }
    case 'search': case 'index': {
      const a = ctx.json && !rest.includes('--json') ? [...rest, '--json'] : rest;
      const r = verb === 'search' ? searchCommand(a, c.root) : indexCommand(a, c.root);
      for (const l of r.lines) say(l);
      if (r.code !== 0 && !ctx.interactive) throw new Error(`${verb} reported a problem (exit ${r.code}). Its output above says what. Try: ${verb} --help`);
      return;
    }
    case 'clockin': case 'clockout': case 'timesheet': case 'hr': case 'me': {
      // Quoted words (a reason) stay one argument, as in a shell.
      const args = tokenize(line.trim()).slice(1);
      const a = ctx.json && !args.includes('--json') ? [...args, '--json'] : args;
      const r = await runDay(verb, a, c.root);
      for (const l of r.lines) say(l);
      if (r.code !== 0 && !ctx.interactive) throw new Error(`${verb} reported a problem (exit ${r.code}). Its output above says what. Try: ${verb} --help`);
      return;
    }
    case 'board': {
      const r = boardCommand(ctx.json && !rest.includes('--json') ? [...rest, '--json'] : rest, c.root, { gh: ghCli });
      for (const l of r.lines) say(l);
      if (r.code !== 0 && !ctx.interactive) throw new Error(`board reported a problem (exit ${r.code}). Its output above says what. Try: board doctor`);
      return;
    }
    case '/': return commandSearch(ctx, words.slice(1).join(' '));
    case 'clear': case 'cls': {
      // Clear the screen and move home; the next prompt redraw follows. The deck handles `clear` itself, before
      // the line reaches the engine, so that it can repaint its own frame.
      process.stdout.write('\u001b[2J\u001b[H');
      return;
    }
    case 'free': return freePort(ctx, rest);
    case 'ports': return portsCmd(ctx, rest);
    case 'theme': {
      const wanted = nextTheme(readTheme(), rest[0]);
      if (!wanted) return ctx.out(`theme is one of: ${THEMES.join(', ')}`);
      saveTheme(wanted);
      ctx.out(`theme: ${wanted}; it applies on the deck and the web`);
      return;
    }
    case 'shell': ctx.out('shell opens a tab on the deck: type deck, then shell [project]'); return;
    case 'folder': case 'editor': case 'terminal': {
      const s = await status(c);
      const named = (w: string | undefined) => s.projects.find((p) => p.name === w);
      // `folder web`, `editor web code`, `terminal`; with no project named, the open tab's project, else the workspace.
      const project = named(rest[0]) ?? named(ctx.scope?.active ?? undefined);
      const tool = verb === 'editor' ? (named(rest[0]) ? rest[1] : rest[0]) ?? 'code' : undefined;
      const dir = project?.dir ?? c.root;
      const label = project ? `${project.name} (${verb === 'folder' ? 'folder' : verb === 'editor' ? tool : 'terminal'})` : verb;
      const { folderOpener, terminalOpener, editorOpener, runOpener } = await import('./open-in.ts');
      const opener = verb === 'folder' ? folderOpener(dir) : verb === 'terminal' ? terminalOpener(dir) : editorOpener(dir, tool);
      say(await runOpener(opener, label));
      return;
    }
    case 'plan': {
      const { planLabel, UPGRADE_URL } = await import('./brand.ts');
      if (!UPGRADE_URL) return say(`${planLabel()}. There is no paid plan.`);
      if (rest[0] !== 'upgrade') return say(`${planLabel()}   upgrade: plan upgrade   (${UPGRADE_URL})`);
      const { openBrowser } = await import('./engine.ts');
      openBrowser(UPGRADE_URL);
      return say(`opening ${UPGRADE_URL} in your browser`);
    }
    case 'copy': {
      const [name, count] = rest;
      if (!name) return say('usage: copy <name> [lines]   (on a project tab: copy)');
      const lines = await c.call<string[]>('logs', { name, n: /^\d+$/.test(count ?? '') ? Number(count) : 200 });
      if (!lines.length) return say(`(no output recorded for ${name})`);
      const by = await (ctx.copy ?? copyText)(lines.join('\n'));
      return say(`copied ${lines.length} line(s) of ${name} to the clipboard (${by})`);
    }
    case 'use': case 'cd': {
      if (!ctx.scope) return say(`${verb} works in the console and the deck: run onecrew, then ${verb} <project>`);
      return say(use(ctx.scope, rest[0], await status(c)));
    }
    case 'projects': {
      if (rest[0] === 'rename' || rest[0] === 'add' || rest[0] === 'remove') {
        const r = await projectsCommand(tokenize(line.trim()).slice(1), c.root, c.root, ctx.json);
        if (r.changed) await c.call('reloadConfig');
        for (const l of r.lines) say(l);
        // A session acting on the renamed project keeps acting on it.
        if (r.changed && rest[0] === 'rename' && ctx.scope?.active === rest[1]) ctx.scope!.active = rest[2] ?? null;
        return;
      }
      const s = await status(c);
      // A solution counts as started while any of its programs runs.
      const runs = (name: string) => s.entries.some((e) => e.project === name && e.state === 'running');
      const stateOf = (name: string) => (runs(name) || (s.projects.find((p) => p.name === name)?.members ?? []).some(runs) ? 'started' : 'stopped');
      if (ctx.json) return say(JSON.stringify(s.projects.map((p) => ({ ...p, state: stateOf(p.name) })), null, 2));
      if (!s.projects.length) return say('no projects configured: onecrew projects add <name> --dir <folder> --command "<start command>"');
      return say(table(s.projects.map((p) => [p.name, p.kind, stateOf(p.name), p.dir]), ['project', 'kind', 'state', 'folder']));
    }
    case 'repos': {
      const s = await status(c);
      if (ctx.json) return say(JSON.stringify(s.repos, null, 2));
      return say(render(reposLines(s)));
    }
    case 'scripts': return scriptsCmd(ctx, rest);
    case 'commands': return commandsCmd(ctx, rest);
    case 'run': return runCmd(ctx, rest);
    case 'start': case 'debug': {
      const s = await status(c);
      const { targets, options } = split(s, rest, true);
      // `all` means everything that can start: one with nothing to start is not a failure.
      const everything = rest.includes('all');
      const already = targets.filter((n) => entry(s, n)?.state === 'running');
      if (already.length && !ctx.json) say(paint(`already running: ${already.join(', ')}`, 'darkgray'));
      const started: string[] = [];
      await eachTarget(ctx, 'start', targets, async (name, quiet) => {
        if (already.includes(name)) return { ok: true, message: 'already running' };
        try {
          const outcome = await startOne(quiet, s, name, options);
          if (outcome === 'started') started.push(name);
          return { ok: outcome !== 'failed', message: outcome === 'failed' ? 'not started' : outcome };
        } catch (err) {
          if (!everything || !/has no start script/.test((err as Error).message)) throw err;
          quiet.out(paint((err as Error).message, 'darkgray'));
          return { ok: true, message: (err as Error).message };
        }
      }, () => started);
      if (started.length) ctx.onStarted?.();
      return;
    }
    case 'up': {
      const s = await status(c);
      const wanted = rest.length ? split(s, rest, false).targets : s.autoStart;
      if (!wanted.length) {
        return say('nothing is set to start automatically. Choose projects with: config set autoStart web,api   (or run: onecrew setup)');
      }
      const toStart = wanted.filter((n) => entry(s, n)?.state !== 'running');
      const already = wanted.filter((n) => !toStart.includes(n));
      if (already.length) say(paint(`already running: ${already.join(', ')}`, 'darkgray'));
      const begun: string[] = [];
      for (const name of toStart) {
        const opts = s.startOptions[name] ?? [];
        if (!ctx.ask && (await needsChoice(c, s, name, opts))) {
          say(paint(`${name} needs an answer first (for example a device) and nobody can be asked here; start it from the console, or set: config set startOptions.${name} "<options>"`, 'yellow'));
          continue;
        }
        if (await startOne(ctx, s, name, opts) === 'started') begun.push(name);
      }
      await settle(ctx, begun);
      if (toStart.length) ctx.onStarted?.();
      return;
    }
    case 'stop': {
      const s = await status(c);
      const names = rest.length === 0 || rest[0] === 'all' ? running(s) : split(s, rest, false, true).targets;
      if (!names.length) return say(ctx.json ? '[]' : 'nothing is running.');
      const results = await c.call<{ name: string; result: string }[]>('stop', { names });
      const failed = results.filter((r) => r.result.startsWith('could not'));
      if (ctx.json) say(JSON.stringify(results.map((r) => ({ ok: !failed.includes(r), target: r.name, action: 'stop', message: r.result })), null, 2));
      else report(ctx, results);
      if (failed.length) throw new Error(`could not stop: ${failed.map((r) => r.name).join(', ')}. They may need an administrator. Try: cleanup, to find what is left running`);
      return;
    }
    case 'restart': case 'rebuild': {
      const s = await status(c);
      const { targets, options } = split(s, rest, true);
      const extra = verb === 'rebuild' ? [await c.call<string>('rebuildArg'), ...options] : options;
      const started: string[] = [];
      await eachTarget(ctx, verb, targets, async (name, quiet) => {
        const prev = entry(s, name);
        if (prev?.state === 'running') report(quiet, await c.call<{ name: string; result: string }[]>('stop', { names: [name] }));
        const outcome = await startOne(quiet, s, name, extra, prev?.answers);
        if (outcome === 'started') started.push(name);
        return { ok: outcome !== 'failed', message: outcome === 'failed' ? 'not started' : outcome };
      }, () => started);
      if (started.length) ctx.onStarted?.();
      return;
    }
    case 'test': case 'lint': case 'build': case 'format': {
      const s = await status(c);
      const { targets, options } = split(s, rest, true);
      for (const name of targets) await runTask(ctx, name, verb, options);
      return;
    }
    case 'task': {
      const [project, task, ...args] = rest;
      if (!project || !task) return say('usage: task <project> <name> [args]   (tasks <project> lists them)');
      return runTask(ctx, project, task, args);
    }
    case 'tasks': {
      const s = await status(c);
      const names = rest.length ? rest : s.projects.map((p) => p.name);
      for (const n of names) {
        const d = await c.call<{ tasks: string[] }>('describe', { project: n });
        say(`${paint(n, colorOf(s, n))}: ${d.tasks.join(' ') || '(none)'}`);
      }
      return;
    }
    case 'check': {
      const e = await c.call<EntryView>('runCheck', { flags: rest, env: ENV() });
      return say(`started ${e.name} (logs ${e.name})`);
    }
    case 'reload': {
      const [project, mode] = rest;
      if (!project) return say('usage: reload <project> [full]');
      const keys = await c.call<{ reload: string; full: string } | null>('reloadKeys', { project });
      if (!keys) return say(`${project} reloads on save; use restart or rebuild for more.`);
      await c.call('send', { project, text: mode === 'full' ? keys.full : keys.reload });
      return;
    }
    case 'send': {
      const [project, ...text] = rest;
      if (!project || !text.length) return say('usage: send <project> <text>   (one character goes as typed)');
      await c.call('send', { project, text: text.join(' ') });
      return;
    }
    case 'logs': {
      const [target, ...more] = rest;
      if (!target) return say('usage: logs <name>[/service] [lines] [text to look for]');
      const { project: name, service } = splitTarget(target);
      const count = /^\d+$/.test(more[0] ?? '') ? Number(more.shift()) || 40 : 40;
      const term = more.join(' ').toLowerCase();
      const view = await status(c);
      if (!view.projects.some((p) => p.name === name) && !view.entries.some((e) => e.name === name)) throw new Error(`nothing here is called '${name}'. Projects: ${view.projects.map((p) => p.name).join(', ') || 'none'}. Try: status`);
      // With a search term or a service, look further back and keep the newest matches.
      let all = await c.call<string[]>('logs', { name, n: term || service ? 5000 : count });
      if (service) {
        const dir = view.projects.find((p) => p.name === name)?.dir;
        const names = dir ? discoverServices(dir).map((x) => x.name) : [];
        if (!names.includes(service)) return say(names.length ? `${name} has no service '${service}'; it runs: ${names.join(', ')}` : `${name} declares no services (no Compose file or Procfile); use: logs ${name}`);
        all = linesOf(all, service, names).slice(-count);
      }
      const lines = term ? all.filter((l) => l.toLowerCase().includes(term)).slice(-count) : all;
      return say(lines.length ? lines.join('\n') : term ? `(no line of ${name} contains '${term}')` : `(no output recorded for ${name})`);
    }
    case 'mute': case 'unmute': {
      if (!rest.length) return say(`usage: ${verb} <name>...`);
      await c.call('mute', { names: rest, muted: verb === 'mute' });
      return say(`${verb}d ${rest.join(', ')}`);
    }
    case 'open': {
      const s = await status(c);
      const p = s.projects.find((x) => x.name === rest[0]);
      if (!p) return say('usage: open <project> [address]   (a running project in your browser, or its own launcher when it has one)');
      // A project with its own launcher opens in it; any other opens where it answers.
      if (p.kind !== 'dev-run') return openAddress(ctx, p.name, rest[1], entry(s, p.name)?.state === 'running');
      if (!ctx.runAttached) return say(`'open ${p.name}' needs the terminal itself, and there is none here. Run it in a terminal: onecrew open ${p.name}`);
      const runner = process.platform === 'win32' ? `${p.dir}\\dev-run.ps1` : `${p.dir}/dev-run.sh`;
      const cmd = buildCommand(runner, { kind: 'open' }, rest.slice(1));
      return ctx.runAttached(cmd.cmd, cmd.args, p.dir);
    }
    case 'cleanup': {
      const confirm = rest.includes('--yes') || rest.includes('-y');
      const r = await c.call<{ leftovers: { pid: number; kind: string; cmd: string }[]; killed: number[] }>('cleanup', { confirm });
      if (!r.leftovers.length) return say('nothing left over.');
      say(table(r.leftovers.map((l) => [String(l.pid), l.kind, l.cmd.slice(0, 110)]), ['pid', 'kind', 'command']));
      return say(confirm ? `stopped ${r.killed.length} of ${r.leftovers.length}.` : 'not stopped. Run `cleanup --yes` to stop these process trees.');
    }
    case 'wait': {
      const sec = Number(rest[0] ?? 1);
      await new Promise((r) => setTimeout(r, Math.max(0, sec) * 1000));
      return;
    }
    case 'config': return configCmd(ctx, rest);
    case 'daemon': {
      const sub = rest[0] ?? 'status';
      if (sub === 'status') {
        const s = await status(c);
        return say(`daemon pid ${s.daemon.pid}, version ${s.daemon.version}, up since ${new Date(s.daemon.startedAt).toLocaleString()}; ${running(s).length} running`);
      }
      if (sub === 'stop' || sub === 'restart') {
        const r = await endService<{ leftRunning: string[] }>(ctx, { stopServices: false, keepWeb: sub === 'restart' });
        const on = r.leftRunning.length ? ` ${r.leftRunning.join(', ')} kept running.` : '';
        if (sub === 'restart' && !ctx.interactive) { (await Client.open(c.root)).close(); say(`The background service restarted.${on}`); }
        else say(`The background service stopped.${on} It starts again with the next command.`);
        ctx.quit?.();
        return;
      }
      return say('usage: daemon status|stop|restart');
    }
    case 'down': {
      const r = await endService<{ stopped: { name: string; result: string }[] }>(ctx, { stopServices: true, endSession: true });
      report(ctx, r.stopped);
      say('Everything stopped, the background service included.');
      ctx.quit?.();
      return;
    }
    case 'biz': return bizCmd(ctx, rest);
    case 'ui': return webCmd(ctx, rest);
    case 'uninstall': return say('uninstall stops the background service this screen runs on, so it runs in a terminal of its own: onecrew uninstall');
    case 'rules': { rulesCommand(tokenize(line.trim()).slice(1), c.root, dataHome(), say); return; }
    case 'qa': { await qaCommand(tokenize(line.trim()).slice(1), c.root, { out: say, services: servicesOf(ctx) }); return; }
    case 'message': { await messageCommand(tokenize(line.trim()).slice(1), c.root, { out: say, copy: copyText }); return; }
    case 'social': { await socialCommand(tokenize(line.trim()).slice(1), c.root, { out: say }); return; }
    case 'deliver': { await deliverCommand(tokenize(line.trim()).slice(1), c.root, say); return; }
    case 'site': { siteCommand(tokenize(line.trim()).slice(1), c.root, say); return; }
    case 'chat': { await chatCommand(tokenize(line.trim()).slice(1), c.root, say, { gh: ghAsync }); return; }
    case 'host': {
      const words = tokenize(line.trim()).slice(1);
      if (words[0] === 'serve') { say('The company server runs on its own, not inside this screen: onecrew host serve in a terminal on the server.'); return; }
      await hostCommand(words, c.root, say, { ask: null });
      return;
    }
    case 'hub': { await hubCommand(tokenize(line.trim()).slice(1), c.root, say); return; }
    case 'scope': { switchCommand(tokenize(line.trim()).slice(1), c.root, say); return; }
    case 'company': {
      const words = tokenize(line.trim());
      // Company setup asks questions, so it gets the real screen for as long as it runs, as setup does.
      if (words[1] === 'setup') { if (!ctx.runAttached) return say(`run it in a shell: onecrew ${line.trim()}`); return ctx.runAttached(process.execPath, [onecrewEntry(), ...words], c.root); }
      await runCompany(words.slice(1), c.root, say); return; }
    case 'role': { await roleCommand(tokenize(line.trim()).slice(1), c.root, say); return; }
    case 'inbox': { await inboxCommand(tokenize(line.trim()).slice(1), c.root, say); return; }
    case 'kickstart': { kickstartCommand(tokenize(line.trim()).slice(1), c.root, say); return; }
    case 'advise': { await adviseCommand(tokenize(line.trim()).slice(1), c.root, say); return; }
    case 'trust': { if (!ctx.runAttached) return say(`run it in a shell: onecrew ${line.trim()}`); return ctx.runAttached(process.execPath, [onecrewEntry(), ...tokenize(line.trim())], c.root); }
    case 'look': { lookCommand(tokenize(line.trim()).slice(1), c.root, say, ctx.json); return; }
    case 'structure': { structureCommand(tokenize(line.trim()).slice(1), c.root, say); return; }
    case 'docs': { docsCommand(tokenize(line.trim()).slice(1), c.root, say, helpCommands(HELP)); return; }
    case 'assets': return ASSET_ACTIONS.includes(rest[0] ?? '') ? void (await assetsCommand(c.root, tokenize(line.trim()).slice(1), say)) : assetsCmd(ctx);
    case 'help': case '?': {
      const topic = rest[0]?.toLowerCase();
      if (topic === 'about') { const { aboutLines } = await import('./brand.ts'); return say(aboutLines(VERSION).join('\n')); }
      if (topic === 'keys' || topic === 'tabs') return say(KEYS);
      if (topic === 'advanced') return say(HELP);
      if (topic) { if (!ctx.interactive) process.exitCode = 2; return say(unknownCommand(topic)); }
      return say(everydayHelp({ shell: false, company: keepsCompany(c.root) }));
    }
    case 'quit': case 'exit': case 'q':
      ctx.quit?.();
      return;
    case 'setup': case 'init': {
      // Both ask questions, so they get the real screen for as long as they run.
      if (!ctx.runAttached) return say(`run it in a shell: onecrew ${line.trim()}`);
      return ctx.runAttached(process.execPath, [onecrewEntry(), ...tokenize(line.trim())], c.root);
    }
    case 'ask': return say('ask works on the screen: type deck, then ask <text>. In a shell, onecrew dispatch "<task>" runs one task');
    case 'history': { const { historyCommand } = await import('../core/agentpane/history-cli.ts'); await historyCommand(tokenize(line.trim()).slice(1), c.root, say, Boolean(ctx.json)); return; }
    case 'usage': case 'capacity': case 'capabilities': case 'account':
    case 'architect': case 'changes': case 'dev': case 'feedback': case 'perf': case 'reliability': case 'risk': case 'runplan': case 'starter': case 'storage': case 'sync': case 'verification': case 'watch': case 'runs': {
      // Answered by this product's own command, in a process of its own, so a long report never holds the screen.
      if (rest[0] === 'otel') return say('usage otel keeps running; start it in a shell: onecrew usage otel');
      if (verb === 'account' && ['add', 'login'].includes(rest[0] ?? '')) return say('on the screen (deck): account add  ·  account login <name>. In a shell: onecrew account add <provider> --here');
      const answer = await new Promise<string>((done) => execFile(process.execPath, [onecrewEntry(), ...tokenize(line.trim())], { cwd: c.root, timeout: 600_000, windowsHide: true }, (err, out, errOut) => done(`${out}${errOut}`.trimEnd() || (err ? err.message : 'done'))));
      return say(answer);
    }
    default:
    {
      if (moduleInstalled(verb)) return runEngine(ctx, tokenize(line.trim()));
      if (!ctx.interactive) process.exitCode = 2;
      return say(unknownCommand(verb));
    }
  }
}

// ---- dev environment ----------------------------------------------------------------------------------------------

async function status(c: Client): Promise<StatusView> {
  return c.call<StatusView>('status');
}

function entry(s: StatusView, name: string): EntryView | undefined {
  return s.entries.find((e) => e.name === name);
}

function running(s: StatusView): string[] {
  return s.entries.filter((e) => e.state === 'running').map((e) => e.name);
}

/** Leading words that are project names (or `all`) are targets; everything after them goes to the project. */
function split(s: StatusView, words: string[], useDefault: boolean, allowJobs = false): { targets: string[]; options: string[] } {
  const known = new Set([...s.projects.map((p) => p.name), ...(allowJobs ? s.entries.map((e) => e.name) : [])]);
  const targets: string[] = [];
  let i = 0;
  for (; i < words.length; i++) {
    const w = words[i] ?? '';
    if (w === 'all') { targets.push(...s.projects.map((p) => p.name)); continue; }
    if (!known.has(w)) break;
    targets.push(w);
  }
  // `start web -- --help`: what follows a lone -- is the project's.
  const options = words.slice(words[i] === '--' ? i + 1 : i);
  const stray = options[0];
  if (stray && !stray.startsWith('-')) {
    const near = suggest(stray, [...known]);
    // One project may take bare arguments. After several, for `stop` (which takes none), or when it looks like a
    // typo, a bare word is a target that does not exist, and nothing is changed.
    if (!targets.length || targets.length > 1 || allowJobs || near) {
      const unknown = options.filter((w) => !w.startsWith('-') && !known.has(w));
      throw new Error(`unknown project '${unknown.join("', '")}': no project here has that name${near ? `; did you mean '${near}'?` : ''}. Known: ${s.projects.map((p) => p.name).join(', ')}. Nothing was changed`);
    }
  }
  // Several targets run in the order the workspace lists them, whatever order they were typed in; jobs follow by name.
  const at = (n: string) => { const k = s.projects.findIndex((p) => p.name === n); return k < 0 ? s.projects.length : k; };
  const ordered = [...new Set(targets)].sort((a, b) => at(a) - at(b) || a.localeCompare(b));
  return { targets: ordered.length ? ordered : useDefault ? s.defaultProjects : [], options };
}

/**
 * Runs an action over each target in turn. One target fails as it always has. With several, a failure is reported on its
 * own line, the rest still run, and the command then fails. With --json the answer is one array of results.
 */
async function eachTarget(ctx: Ctx, action: string, targets: string[], run: (name: string, ctx: Ctx) => Promise<{ ok: boolean; message: string }>, started: () => readonly string[] = () => []): Promise<void> {
  const results: { ok: boolean; target: string; action: string; message: string }[] = [];
  for (const target of targets) {
    const said: string[] = [];
    const quiet: Ctx = ctx.json ? { ...ctx, out: (t) => { said.push(t); } } : ctx;
    try {
      const r = await run(target, quiet);
      results.push({ ok: r.ok, target, action, message: r.ok ? r.message : said.at(-1) ?? r.message });
    } catch (err) {
      if (targets.length === 1 && !ctx.json) throw err;
      const message = (err as Error).message;
      if (!ctx.json) ctx.out(paint(`${target}: ${message}`, 'red'));
      results.push({ ok: false, target, action, message });
    }
  }
  const ended = await settle(ctx, started());
  for (const r of results) { const why = ended.get(r.target); if (why) { r.ok = false; r.message = why; } }
  if (ctx.json) ctx.out(JSON.stringify(results, null, 2));
  const failed = results.filter((r) => !r.ok);
  if (failed.length && (!ctx.interactive || targets.length > 1)) throw new Error(`${action} failed for: ${failed.map((r) => r.target).join(', ')}. The red lines above say why. Try: logs ${failed[0]!.target}`);
}

/**
 * Watches projects just started for a few seconds, together, so one that ends at once is never reported as started. A
 * project that has named an address is up and is not waited for. Returns why each ended one ended.
 */
async function settle(ctx: Ctx, names: readonly string[]): Promise<Map<string, string>> {
  const ended = new Map<string, string>();
  const waiting = new Set(names);
  if (!waiting.size) return ended;
  const until = Date.now() + (ctx.settleMs ?? 2500);
  const say = ctx.json ? () => undefined : ctx.out;
  for (;;) {
    const s = await status(ctx.client);
    for (const name of [...waiting]) {
      const e = entry(s, name);
      if (e && (e.state === 'exited' && e.exitCode !== 0 || e.state === 'lost')) {
        waiting.delete(name);
        const code = e.state === 'lost' ? 'its process was lost' : `exit code ${e.exitCode ?? 'unknown'}`;
        ended.set(name, `${name} stopped as soon as it started (${code})${e.note ? `: ${e.note}` : ''}`);
        say(paint(ended.get(name)!, 'red'));
        for (const l of errorLines(e.tail)) say(paint(`  ${l}`, 'red'));
        say(paint(`  Try: ${fixLine(hintsFor(e, name))}`, 'yellow'));
      } else if (!e || e.state === 'exited' || Date.now() >= until || services([], e.tail).length) {
        waiting.delete(name);
        say(e?.state === 'exited' ? paint(`${name} ran and finished`, 'green') + paint(`   (logs ${name})`, 'darkgray') : paint(`started ${name}`, colorOf(s, name)) + paint(`   (logs ${name})`, 'darkgray'));
      }
    }
    if (!waiting.size) return ended;
    await new Promise((r) => setTimeout(r, Math.min(150, Math.max(1, until - Date.now()))));
  }
}

/** Would starting this project ask a question that the saved options do not already answer? */
async function needsChoice(c: Client, s: StatusView, name: string, options: string[]): Promise<boolean> {
  if (s.projects.find((p) => p.name === name)?.kind !== 'dev-run') return false;
  const d = await c.call<{ hasChoices: boolean }>('describe', { project: name });
  if (!d.hasChoices) return false;
  const ch = await c.call<{ kind: string; param?: string }>('choices', { project: name });
  if (ch.kind !== 'question' || !ch.param) return false;
  return !options.some((o) => o.toLowerCase() === `-${ch.param}`.toLowerCase() || o.toLowerCase() === `--${ch.param}`.toLowerCase());
}

/** Whatever stops a start, before or after the daemon is asked, is kept with the project so its tab can show it. */
async function startOne(ctx: Ctx, s: StatusView, name: string, options: string[], previousAnswers?: string[]): Promise<'started' | 'skipped' | 'failed'> {
  const said: string[] = [];
  const heard: Ctx = { ...ctx, out: (t) => { said.push(t.replace(/\[[\d;]*m/g, '')); ctx.out(t); } };
  const record = (lines: string[]) => ctx.client.call('startFailed', { project: name, lines }).catch(() => undefined);
  try {
    const outcome = await attemptStart(heard, s, name, options, previousAnswers);
    if (outcome === 'failed') await record(said);
    return outcome;
  } catch (err) {
    // A project with nothing to start is not a failed run.
    if (!/has no start script|already running/.test((err as Error).message)) await record([(err as Error).message, ...said]);
    throw err;
  }
}

async function attemptStart(ctx: Ctx, s: StatusView, name: string, options: string[], previousAnswers?: string[]): Promise<'started' | 'skipped' | 'failed'> {
  const c = ctx.client;
  let answers = previousAnswers ?? [];
  if (!answers.length) {
    const project = s.projects.find((p) => p.name === name);
    if (project?.kind === 'dev-run') {
      const d = await c.call<{ hasChoices: boolean }>('describe', { project: name });
      if (d.hasChoices) {
        ctx.out(paint(`checking what ${name} needs...`, 'darkgray'));
        const ch = await c.call<{ kind: string; note?: string; param?: string; prompt?: string; options: { label: string; value: string }[] }>('choices', { project: name });
        if (ch.kind === 'note') { ctx.out(paint(`${name}: ${ch.note}`, 'red')); return 'failed'; }
        if (ch.kind === 'question' && ch.param) {
          const passed = options.some((o) => o.toLowerCase() === `-${ch.param}`.toLowerCase() || o.toLowerCase() === `--${ch.param}`.toLowerCase());
          if (!passed) {
            if (!ctx.ask) { ctx.out(paint(`${name} asks "${ch.prompt}"; pass the answer as an option, e.g. start ${name} -${ch.param} <value>`, 'red')); return 'failed'; }
            const menu = [`${name}: ${ch.prompt}`, ...ch.options.map((o, i) => `  ${i + 1}) ${o.label}`), '  0) skip'].join('\n');
            ctx.out(paint(menu, 'cyan'));
            let picked: { label: string; value: string } | undefined;
            // Three tries, then skip: input that has ended answers the same wrong thing forever.
            for (let tries = 0; ; tries += 1) {
              const answer = (await ctx.ask('choose> ')).trim();
              const n = Number(answer);
              if (answer === '0') { ctx.out(paint(`skipped ${name}`, 'darkgray')); return 'skipped'; }
              if (Number.isInteger(n) && n >= 1 && n <= ch.options.length) { picked = ch.options[n - 1]; break; }
              picked = ch.options.find((o) => o.value.toLowerCase() === answer.toLowerCase());
              if (picked) break;
              if (tries >= 2) { ctx.out(paint(`skipped ${name}: no valid answer. Start it with: start ${name} -${ch.param} <value>`, 'yellow')); return 'skipped'; }
              ctx.out(paint(`Enter a number from 0 to ${ch.options.length}.`, 'yellow'));
            }
            if (picked) answers = await c.call<string[]>('answerFor', { param: ch.param, value: picked.value });
          }
        }
      }
    }
  }
  await c.call<{ entry: EntryView }>('start', { project: name, extra: options, answers, env: ENV() });
  return 'started';
}

/**
 * `ports`: the local ports and addresses each project named in its own output and links, the place a developer looks
 * for "where is it running". Nothing is guessed and nothing is asked of the system; `free <port>` says what holds one.
 */
/** The line about this account's port range on a shared server, or null when none is set. */
function ownRange(): string | null {
  try {
    const r = rangeFrom(process.env[RANGE_ENV], currentPerson()?.uid ?? null);
    return r ? `your port range: ${r.start}-${r.end} (each project onecrew starts gets a PORT from it)` : null;
  } catch (err) {
    return (err as Error).message;
  }
}

async function portsCmd(ctx: Ctx, words: string[]): Promise<void> {
  const s = await status(ctx.client);
  const name = words.find((w) => !w.startsWith('--')) ?? null;
  if (name && !s.projects.some((p) => p.name === name)) throw new Error(`unknown project '${name}': no project here has that name. Known: ${s.projects.map((p) => p.name).join(', ')}. Try: projects to list them, or projects add <folder>`);
  const rows = [];
  for (const p of s.projects.filter((x) => !name || x.name === name)) {
    const lines = await ctx.client.call<string[]>('logs', { name: p.name, n: 500 }).catch(() => [] as string[]);
    const links = await ctx.client.call<{ url: string }[]>('links', { project: p.name }).catch(() => [] as { url: string }[]);
    const found = portsIn([...links.map((l) => l.url), ...lines]);
    const state = s.entries.find((e) => e.name === p.name)?.state ?? 'stopped';
    rows.push({ project: p.name, state, ports: found.all, refused: found.taken, addresses: links.map((l) => l.url) });
  }
  if (ctx.json) return ctx.out(JSON.stringify(rows, null, 2));
  if (!rows.length) return ctx.out('no projects here yet.');
  const named = rows.filter((r) => r.ports.length || r.addresses.length);
  if (named.length) {
    ctx.out(table(named.map((r) => [r.project, r.state, r.ports.join(', ') + (r.refused ? ` (${r.refused} was in use)` : ''), r.addresses[0] ?? '']), ['project', 'state', 'ports', 'address']));
  }
  const silent = rows.filter((r) => !r.ports.length && !r.addresses.length).map((r) => r.project);
  if (silent.length) ctx.out(paint(`no port named yet: ${silent.join(', ')}`, 'darkgray'));
  const range = ownRange();
  if (range) ctx.out(range);
  ctx.out(paint('what holds a port: free <port>, which asks before it stops anything   ·   open one in your browser: open <project>', 'darkgray'));
}

/**
 * `free` on a project tab, or `free <project>`, frees the port that project uses; `free <port>` names one. What holds
 * the port is shown and a person says yes before it is stopped.
 */
async function freePort(ctx: Ctx, words: string[]): Promise<void> {
  const yes = words.includes('--yes');
  const args = words.filter((w) => w !== '--yes');
  const s = await status(ctx.client);
  const name = args[0] && !/^\d+$/.test(args[0]) ? args.shift()! : ctx.scope?.active ?? null;
  if (name && !s.projects.some((p) => p.name === name)) throw new Error(`unknown project '${name}': no project here has that name. Known: ${s.projects.map((p) => p.name).join(', ')}. Try: projects to list them, or projects add <folder>`);
  let port = args[0] ? Number(args[0]) : null;
  if (port !== null && !valid(port)) throw new Error('usage: free [project] [port] [--yes]. A port is a whole number from 1 to 65535, e.g. free 3000');
  if (port === null) {
    if (!name) throw new Error('which port? No project or port was named. On a project screen type free; elsewhere free <project> or free <port>, e.g. free 3000');
    const lines = await ctx.client.call<string[]>('logs', { name, n: 500 });
    const links = await ctx.client.call<{ url: string }[]>('links', { project: name }).catch(() => []);
    const found = portsIn([...links.map((l) => l.url), ...lines]);
    // The port the last run was refused is the one in the way; otherwise a project that names one port means it.
    port = found.taken ?? (found.all.length === 1 ? found.all[0]! : null);
    if (port === null) return ctx.out(found.all.length ? `${name} names several ports: ${found.all.join(', ')}. Say which: free ${found.all[0]}` : `${name} has named no port in its output or links. Say which: free <port>`);
  }
  const holders = await holdersOf(port);
  if (!holders.length) return ctx.out(`port ${port} is free already.`);
  const mine = s.entries.filter((e) => e.state === 'running');
  for (const h of holders) {
    const own = mine.find((e) => e.pid === h.pid || e.childPid === h.pid);
    if (h.pid <= 4 || h.pid === process.pid || h.pid === s.daemon.pid) { ctx.out(paint(`port ${port} is held by pid ${h.pid}, which is the system or onecrew itself; it is not stopped.`, 'yellow')); continue; }
    ctx.out(`port ${port} is held by pid ${h.pid}${own ? ` (your running ${own.name})` : ''}: ${h.command.slice(0, 140)}`);
    if (!yes) {
      if (!ctx.ask) { ctx.out(`not stopped: nobody can be asked here. To stop it: free ${port} --yes`); if (!ctx.interactive) process.exitCode = 1; continue; }
      if (!/^y(es)?$/i.test((await ctx.ask(`stop it? [y/N] `)).trim())) { ctx.out('left running.'); continue; }
    }
    if (own) report(ctx, await ctx.client.call<{ name: string; result: string }[]>('stop', { names: [own.name] }));
    else {
      const r = await killTree(h.pid, 3000);
      if (r.method === 'failed') throw new Error(`could not stop pid ${h.pid}, so port ${port} is still held. It may belong to another user or need an administrator: stop it from an administrator terminal, then type free ${port} again`);
      ctx.out(`stopped pid ${h.pid}; port ${port} should be free${name ? `: start ${name}` : ''}`);
    }
  }
}

async function shell(ctx: Ctx, command: string): Promise<void> {
  const s = await status(ctx.client);
  const project = s.projects.find((p) => p.name === ctx.scope?.active);
  if (!project) throw new Error('no project is chosen, so there is no folder to run it in. Try: use <project>, or open its screen in the deck; from a script: onecrew exec <project> -- <command>');
  if (!command) throw new Error('usage: !<command>. Nothing came after the !, e.g. !npm ci');
  const name = `${project.name}:sh`;
  await ctx.client.call<EntryView>('runCommand', { name, dir: project.dir, command, env: ENV() });
  ctx.out(`running in ${project.name}: ${command}   (logs ${name}; stop ${name})`);
}

async function runTask(ctx: Ctx, project: string, task: string, args: string[]): Promise<void> {
  const e = await ctx.client.call<EntryView>('runTask', { project, task, extra: args, env: ENV() });
  ctx.out(`started ${e.name} in the background (logs ${e.name})`);
}

function report(ctx: Ctx, results: { name: string; result: string }[]): void {
  for (const r of results) ctx.out(`${r.name}: ${r.result}`);
}

/** Every command with what it does, straight from the engine's help, so nobody has to memorize them. */
export function commandList(): { command: string; description: string; group: string }[] {
  const out: { command: string; description: string; group: string }[] = [];
  let group = 'Other';
  for (const line of HELP.split('\n')) {
    // A short line at the margin heads the commands under it; what follows in brackets explains the heading.
    const head = /^([A-Z][^(:.;]{1,40}?)\s*(\(.*\))?:?$/.exec(line);
    if (head) group = head[1]!;
    // One command to a line: its usage, two spaces, what it does. The words before the first argument name it.
    const m = /^ {2}(\S.*?)(?: {2,}(.+))?$/.exec(line);
    if (!m) continue;
    const words = m[1]!.split(' ');
    const at = words.findIndex((w, n) => n > 0 && /^[[<"-]|[|]|=/.test(w));
    const named = at < 0 ? words : words.slice(0, at);
    const args = at < 0 ? '' : words.slice(at).join(' ');
    out.push({ command: named.join(' '), description: [args, m[2]?.trim()].filter(Boolean).join('   '), group });
  }
  return out;
}

/** What is wrong with a typed word that no command answers to, so a slip is said before a workspace opens for it. */
export function notACommand(verb: string): string | undefined {
  const v = verb.toLowerCase();
  const known = COMMANDS.includes(v) || ENGINE_VERBS.has(v) || REPO_VERBS.has(v) || ['?', 'q', 'list'].includes(v) || v.startsWith('!') || moduleInstalled(v);
  return known ? undefined : unknownCommand(v);
}

/** What to say to a word that is no command here: one that only the screen has, a likely meant one, or neither. */
function unknownCommand(verb: string): string {
  if (!COMMANDS.includes(verb) && commandList().some((x) => x.command.split(' ')[0] === verb)) return `${verb} works on the screen: open it with onecrew, then type ${verb}`;
  const near = suggest(verb, COMMANDS);
  return `unknown command '${verb}'${near ? `; did you mean '${near}'?` : ''}   (help lists them)`;
}

/** `/ <text>`: search the command catalogue; `/` alone lists everything. Nothing runs until the user types it. */
function commandSearch(ctx: Ctx, query: string): void {
  const q = query.trim().toLowerCase();
  const all = commandList();
  const hits = q ? all.filter((c) => c.command.includes(q) || c.description.toLowerCase().includes(q)) : all;
  if (!hits.length) {
    const near = suggest(query.trim(), all.map((c) => c.command));
    ctx.out(`no command matches '${query.trim()}'${near ? `; did you mean '${near}'?` : ''}`);
    return;
  }
  ctx.out([paint(`/ ${all.length} commands${q ? ` — matching '${q}'` : ''}: type one at the prompt; / <text> searches again`, 'darkgray'), ...hits.map((c) => `  ${c.command.padEnd(24)}${c.description}`)].join('\n'));
}

/** What runs in the background right now, each with the way to stop it: daemon jobs and the repository's schedules. */
async function jobsCmd(ctx: Ctx, rest: string[]): Promise<void> {
  const repo = (): string => repoRoot(ctx.client.root);
  const schedule = (): { jobs: { id: string; at: string; paused?: boolean }[]; last: Record<string, number> } => {
    try { return { jobs: readSchedule(repo()).jobs, last: lastRuns(repo()) }; } catch { return { jobs: [], last: {} }; }
  };
  const all = async (): Promise<BackgroundEntry[]> => { const s = await status(ctx.client); const sc = schedule(); return listBackground(s.entries, sc.jobs, sc.last, new QaRuns(repo()).list()); };
  if (rest[0] === 'stop') {
    const id = rest[1];
    const found = (await all()).find((e) => e.id === id);
    if (!found) throw new Error(`no background entry '${id ?? ''}': nothing running in the background has that id. Ids: ${(await all()).map((e) => e.id).join(', ') || 'none'}. Try: jobs`);
    if (found.kind === 'qa') new QaRuns(repo()).control(found.id.slice(3), 'stop');
    else if (found.kind === 'schedule') pauseSchedule(repo(), found.name);
    else await ctx.client.call('stop', { names: [found.name] });
    return ctx.out(`stopped ${found.id}`);
  }
  const entries = await all();
  if (rest.includes('--json') || ctx.json) return ctx.out(JSON.stringify(entries, null, 2));
  if (!entries.length) return ctx.out('nothing runs in the background (schedule one: onecrew schedule add <id> --check <name> --at "<when>").');
  ctx.out(table(entries.map((e) => [e.id, e.state, e.owner, e.startedAt ? age(e.startedAt) : '—', e.last ?? '—']), ['id', 'state', 'owner', 'started', 'last']));
  ctx.out('stop one: jobs stop <id>   machine form: jobs --json');
}

async function showStatus(ctx: Ctx, json: boolean): Promise<void> {  const s = await status(ctx.client);
  if (json || ctx.json) return ctx.out(JSON.stringify(s, null, 2));
  const lines = [{ text: gitLine(s), color: 'cyan' as const }];
  ctx.out(render(lines));
  if (s.repos.length > 1) ctx.out(render(reposLines(s)));
  // Asking a project for its tasks runs its launcher, so ask them all at once.
  const tasks = await Promise.all(s.projects.map((p) => ctx.client.call<{ tasks: string[] }>('describe', { project: p.name }).then((d) => d.tasks, () => null)));
  s.projects.forEach((p, i) => ctx.out(render(card(s, p, tasks[i] ?? null, true))));
  const jobs = jobLines(s);
  if (jobs.length) ctx.out(render(jobs));
}

async function configCmd(ctx: Ctx, rest: string[]): Promise<void> {
  const [action = 'list', key, ...value] = rest;
  if (action === 'models') return execute(['models', ...rest.slice(1)].join(' '), ctx);
  if (!['list', 'get', 'set', 'unset'].includes(action)) return ctx.out('usage: config list | get <key> | set <key> <value> | unset <key>');
  const json = Boolean(ctx.json) || rest.includes('--json');
  const r = await ctx.client.call('config', { action, key: key === '--json' ? undefined : key, value: value.filter((v) => v !== '--json').join(' ') });
  if (json || action !== 'list') return ctx.out(JSON.stringify(r, null, 2));
  // Every setting there is, set or not, so the list says what can be changed and not only what has been.
  const all = (r ?? {}) as Record<string, unknown>;
  const shown = (v: unknown) => v === undefined || v === null ? 'not set' : Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v);
  const rows = CONFIG_KEYS.map((k) => `  ${k.padEnd(18)} ${shown(all[k])}`);
  const per = (['reloadKeys', 'startOptions'] as const).flatMap((f) => Object.entries((all[f] as Record<string, unknown>) ?? {}).map(([p, v]) => `  ${`${f}.${p}`.padEnd(18)} ${shown(v)}`));
  ctx.out(['Workspace settings', ...rows, ...(per.length ? ['', 'Per project', ...per] : []), '', 'config set <setting> <value> changes one; config unset <setting> clears it; config list --json prints them as JSON'].join('\n'));
}

// ---- scripts (what the projects can run, like an editor's task picker) ------------------------------------------------

interface ScriptGroup {
  project: string;
  dir: string;
  scripts: ScriptDef[];
}

async function scriptsCmd(ctx: Ctx, rest: string[]): Promise<void> {
  const project = rest.find((a) => !a.startsWith('--'));
  const groups = await ctx.client.call<ScriptGroup[]>('scripts', { project });
  if (ctx.json) return ctx.out(JSON.stringify(groups, null, 2));
  if (!groups.length) return ctx.out('no scripts found (package.json scripts, .vscode/tasks.json, Makefile, justfile, scripts/ files).');
  for (const g of groups) {
    ctx.out(paint(`${g.project}`, 'cyan') + paint(`  ${g.dir}`, 'darkgray'));
    ctx.out(table(g.scripts.map((x) => [x.name, x.source + (x.service ? ' (runs until stopped)' : ''), x.detail.replace(/\s+/g, ' ').slice(0, 70)])).replace(/^/gm, '  '));
  }
  ctx.out(paint('run one with: run <project>/<script> [args]   or just: run   (pick from a list)', 'darkgray'));
}

/** What each project's toolchain usually needs (npm ci, docker compose up, flutter doctor), shown with the exact command. Nothing runs. */
async function commandsCmd(ctx: Ctx, rest: string[]): Promise<void> {
  const s = await status(ctx.client);
  const name = rest.find((a) => !a.startsWith('--'));
  const projects = name ? s.projects.filter((p) => p.name === name) : s.projects;
  if (name && !projects.length) return ctx.out(`no project named '${name}'   projects: ${s.projects.map((p) => p.name).join(', ')}`);
  const groups = projects.map((p) => {
    let problem: string | undefined;
    let commands: Suggestion[];
    try { commands = suggestCommands(p.dir); } catch (e) { problem = (e as Error).message; commands = detectCommands(p.dir); }
    return { project: p.name, dir: p.dir, commands, ...(problem ? { problem } : {}) };
  });
  if (ctx.json) return ctx.out(JSON.stringify(groups, null, 2));
  const shown = groups.filter((g) => g.commands.length || g.problem);
  if (!shown.length) return ctx.out('no toolchain found (package.json, pubspec.yaml, pyproject.toml, a compose file, *.csproj, go.mod, Cargo.toml). Add your own in <project>/.onecrew/commands.json');
  for (const g of shown) {
    ctx.out(paint(g.project, 'cyan') + paint(`  ${g.dir}`, 'darkgray'));
    if (g.problem) ctx.out(paint(`  ${g.problem}`, 'yellow'));
    if (g.commands.length) ctx.out(table(g.commands.map((x) => [x.command, x.toolchain, x.description])).replace(/^/gm, '  '));
  }
  ctx.out(paint('nothing runs by itself: to run one, type it after a bang in the project, for example  !npm ci  (it runs in the project folder)', 'darkgray'));
}

async function runCmd(ctx: Ctx, rest: string[]): Promise<void> {
  const c = ctx.client;
  const groups = await c.call<ScriptGroup[]>('scripts', {});
  const flat = groups.flatMap((g) => g.scripts.map((sc) => ({ project: g.project, def: sc })));
  const [id, ...args] = rest;
  if (!id) {
    if (!ctx.ask) return ctx.out('usage: run <project>/<script> [args]   (scripts lists them)');
    flat.forEach((x, i) => ctx.out(`  ${String(i + 1).padStart(3)}) ${(x.project + '/' + x.def.name).padEnd(32)} ${paint(x.def.source, 'darkgray')}  ${x.def.detail.replace(/\s+/g, ' ').slice(0, 60)}`));
    const answer = (await ctx.ask('run which? (number, 0 cancels) > ')).trim();
    const pick = flat[Number(answer) - 1];
    if (!pick) return ctx.out('cancelled.');
    return runScript(ctx, pick.project, pick.def.name, args);
  }
  const slash = id.indexOf('/');
  if (slash > 0 && groups.some((g) => g.project === id.slice(0, slash))) return runScript(ctx, id.slice(0, slash), id.slice(slash + 1), args);
  const matches = flat.filter((x) => x.def.name === id);
  if (matches.length === 1 && matches[0]) return runScript(ctx, matches[0].project, matches[0].def.name, args);
  if (matches.length > 1) return ctx.out(`'${id}' exists in several projects; say which: ${matches.map((m) => `${m.project}/${m.def.name}`).join(', ')}`);
  // `run <project>` starts the project.
  const s = await status(c);
  if (s.projects.some((p) => p.name === id)) return execute(`start ${rest.join(' ')}`, ctx);
  return ctx.out(`no script or project named '${id}'; scripts lists what can run.`);
}

async function runScript(ctx: Ctx, project: string, name: string, args: string[]): Promise<void> {
  const e = await ctx.client.call<EntryView>('runScript', { project, name, extra: args, env: ENV() });
  ctx.out(`started ${e.name} in the background (logs ${e.name})`);
}

// ---- business -----------------------------------------------------------------------------------------------------

function flagValue(words: string[], flag: string): string | undefined {
  const i = words.indexOf(flag);
  return i >= 0 ? words[i + 1] : undefined;
}

function withoutFlags(words: string[], flags: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    if (flags.includes(words[i] ?? '')) { i++; continue; }
    out.push(words[i] ?? '');
  }
  return out;
}

/** The local web interface (`onecrew ui`), served by the daemon. `start` prints a sign-in link that carries a one-time token. */
async function webCmd(ctx: Ctx, rest: string[]): Promise<void> {
  const c = ctx.client;
  const say = ctx.out;
  const sub = rest[0] ?? 'status';
  const port = rest[1] && !rest[1].startsWith('-') ? Number(rest[1]) : undefined;
  if (sub === 'start' || sub === 'open') {
    const info = await c.call<WebInfo>('webStart', { port });
    if (!info.url) return say('the local web is already running without a sign-in link; use `onecrew ui stop`, then start it again');
    say(paint(`local web: ${info.url}`, 'cyan'));
    say(paint('open that link in your browser; it carries a one-time sign-in token and the server listens on 127.0.0.1 only', 'darkgray'));
    if (sub === 'open' || rest.includes('--open')) openInBrowser(info.url);
    return;
  }
  if (sub === 'stop') {
    await c.call('webStop', {});
    return say('local web stopped');
  }
  const info = await c.call<WebInfo>('webInfo', {});
  return say(info.running ? `local web running at ${info.url}; sign in with the link that 'onecrew ui start' printed` : 'the local web is not running (onecrew ui start)');
}

function openInBrowser(url: string): void {
  const cmd = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(cmd, process.platform === 'win32' ? ['/c', 'start', '', url] : [url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

async function bizCmd(ctx: Ctx, rest: string[]): Promise<void> {
  const c = ctx.client;
  const say = ctx.out;
  const sub = rest[0] ?? 'status';
  const args = rest.slice(1);
  switch (sub) {
    case 'status': {
      const products = await c.call<ProductSummary[]>('bizSummary');
      if (ctx.json) return say(JSON.stringify(products, null, 2));
      if (!products.length) return say('no products yet. Create one with: biz new product <slug> [--name "Name"] [--owner CEO]');
      for (const p of products) {
        const proposed = p.decisions.filter((d) => d.state === 'proposed');
        const ready = p.dataRoom.filter((r) => r.ready).length;
        const missing = p.missing.reduce((n, m) => n + m.count, 0);
        say(paint(`${p.name} (${p.slug})`, 'cyan') + `  ${p.stage}`);
        say(`  decisions ${p.decisions.length} (${proposed.length} awaiting a decision)   research ${p.research.length}   docs ${p.docs}`);
        say(`  finance models ${p.models.join(', ') || 'none'}   templates ${p.templates.length}   data room ${p.dataRoom.length ? `${ready}/${p.dataRoom.length} ready` : 'none'}`);
        if (missing) say(paint(`  ${missing} item(s) marked missing across ${p.missing.length} document(s)`, 'yellow'));
        if (p.stale.length) say(paint(`  ${p.stale.length} document(s) not reviewed for a while (oldest ${Math.max(...p.stale.map((s) => s.days))} days)`, 'yellow'));
        for (const d of proposed.slice(0, 5)) say(paint(`  awaiting: ${d.number} ${d.title}`, 'gray'));
      }
      return;
    }
    case 'check': {
      const findings = await c.call<Finding[]>('bizCheck');
      if (ctx.json) return say(JSON.stringify(findings, null, 2));
      const shown = args.includes('--all') ? findings : findings.filter((f) => f.severity !== 'info');
      for (const f of shown) say(`${paint(f.severity.padEnd(5), f.severity === 'error' ? 'red' : f.severity === 'warn' ? 'yellow' : 'darkgray')} ${f.rule.padEnd(18)} ${f.file}  ${f.message}`);
      const count = (sev: string) => findings.filter((f) => f.severity === sev).length;
      return say(`${count('error')} error(s), ${count('warn')} warning(s), ${count('info')} note(s)${args.includes('--all') ? '' : ' (notes hidden; --all shows them)'}`);
    }
    case 'new': {
      const [kind, ...more] = args;
      if (kind === 'product') {
        const slug = more[0];
        if (!slug) return say('usage: biz new product <slug> [--name "Display Name"] [--owner Role]');
        const files = await c.call<string[]>('bizNewProduct', { slug, name: joinQuoted(flagValue(more, '--name'), more, '--name'), owner: flagValue(more, '--owner') });
        return say(`created:\n  ${files.join('\n  ')}`);
      }
      if (kind === 'decision' || kind === 'research') {
        const [product, ...titleWords] = withoutFlags(more, ['--owner']);
        const title = titleWords.join(' ').replace(/^"|"$/g, '');
        if (!product || !title) return say(`usage: biz new ${kind} <product> <title...>`);
        if (kind === 'decision') {
          const r = await c.call<{ file: string; number: string }>('bizNewDecision', { product, title });
          return say(`decision ${r.number} (Proposed): ${r.file}\nIt is listed in the product's decisions index; fill each **missing** section.`);
        }
        const f = await c.call<string>('bizNewResearch', { product, title, owner: flagValue(more, '--owner') });
        return say(`research record: ${f}`);
      }
      return say('usage: biz new product|decision|research ...');
    }
    case 'decisions': {
      const products = await c.call<ProductSummary[]>('bizSummary');
      const only = args.find((a) => !a.startsWith('--'));
      const rows: string[][] = [];
      for (const p of products.filter((x) => !only || x.slug === only)) {
        for (const d of p.decisions) {
          if (args.includes('--proposed') && d.state !== 'proposed') continue;
          rows.push([p.slug, d.number, d.state, d.date ?? '', d.title.slice(0, 70)]);
        }
      }
      return say(rows.length ? table(rows, ['product', '#', 'state', 'date', 'decision']) : 'no decisions match.');
    }
    case 'dataroom': {
      const products = await c.call<ProductSummary[]>('bizSummary');
      const p = products.find((x) => x.slug === args[0]);
      if (!p) return say('usage: biz dataroom <product>');
      if (!p.dataRoom.length) return say(`${p.slug} has no fundraising/data-room.md checklist.`);
      say(table(p.dataRoom.map((r) => [r.ready ? 'ready' : 'open', r.area, r.item.slice(0, 60), r.state.slice(0, 40)]), ['', 'area', 'item', 'state']));
      return say(`${p.dataRoom.filter((r) => r.ready).length} of ${p.dataRoom.length} ready`);
    }
    case 'models': {
      const products = await c.call<ProductSummary[]>('bizSummary');
      for (const p of products) if (p.models.length) say(`${p.slug}: ${p.models.join(', ')}   (biz run ${p.slug} [model])`);
      return;
    }
    case 'run': {
      const [product, model] = args;
      if (!product) return say('usage: biz run <product> [model]   (biz models lists them)');
      const e = await c.call<EntryView>('bizRunModel', { product, model, env: ENV() });
      return say(`started ${e.name} (logs ${e.name})`);
    }
    case 'templates': {
      const products = await c.call<ProductSummary[]>('bizSummary');
      for (const p of products) if (p.templates.length) say(`${p.slug}: ${p.templates.map((t) => `products/${p.slug}/templates/${t}`).join('  ')}`);
      return;
    }
    case 'fill': {
      const [file, ...pairs] = args;
      if (!file) return say('usage: biz fill <file relative to the business repo> Key=Value ...   (quote values with spaces)');
      const values: Record<string, string> = {};
      for (const p of pairs) {
        const i = p.indexOf('=');
        if (i > 0) values[p.slice(0, i)] = p.slice(i + 1).replace(/^"|"$/g, '');
      }
      const r = await c.call<{ text: string; missing: string[] }>('bizFill', { file, values });
      say(r.text);
      if (r.missing.length) say(paint(`\nstill to fill: ${r.missing.map((m) => `{{${m}}}`).join(', ')}`, 'yellow'));
      return;
    }
    default:
      return say('biz status | check [--all] | new product|decision|research | decisions [product] [--proposed] | dataroom <product> | models | run <product> [model] | templates | fill <file> Key=Value...');
  }
}

function joinQuoted(first: string | undefined, words: string[], flag: string): string | undefined {
  if (!first) return undefined;
  if (!first.startsWith('"')) return first;
  const i = words.indexOf(flag);
  const parts: string[] = [];
  for (let j = i + 1; j < words.length; j++) {
    parts.push(words[j] ?? '');
    if ((words[j] ?? '').endsWith('"')) break;
  }
  return parts.join(' ').replace(/^"|"$/g, '');
}

async function assetsCmd(ctx: Ctx): Promise<void> {
  const inv = await ctx.client.call<AssetInventory>('assets');
  if (ctx.json) return ctx.out(JSON.stringify(inv, null, 2));
  ctx.out(paint(`assets in ${inv.root}`, 'cyan'));
  for (const b of inv.brands) ctx.out(`  brand ${b.name.padEnd(14)} ${String(b.files).padStart(4)} files   ${b.kinds.map((k) => `${k.kind} ${k.files}`).join(', ')}`);
  if (inv.icons) ctx.out(`  icons ${inv.icons}`);
  const videos = inv.videos.filter((v) => v.count);
  if (videos.length) ctx.out(`  videos ${videos.map((v) => `${v.product}/${v.kind} ${v.count}`).join(', ')}`);
  const empty = inv.videos.filter((v) => !v.count).map((v) => `${v.product}/${v.kind}`);
  if (empty.length) ctx.out(paint(`  no videos yet: ${empty.join(', ')}`, 'darkgray'));
  ctx.out(`  by type ${inv.byExtension.slice(0, 8).map((e) => `${e.ext} ${e.files}`).join(', ')}`);
  if (inv.newestAsset) ctx.out(`  newest ${inv.newestAsset.file} (${new Date(inv.newestAsset.at).toLocaleString()})`);
  if (inv.scripts.length) ctx.out(paint(`  run them as a project: start visuals | task visuals <script>   (${inv.scripts.slice(0, 10).join(' ')}${inv.scripts.length > 10 ? ' ...' : ''})`, 'gray'));
}

/** The places and keys of the deck, in one list: what a click does is always also a key and a typed command. */
export const KEYS = `Places (click, key or command): the same seven, in the same order, in the terminal and in the browser
  Inbox                         Alt+1, tab inbox: what waits for you, the next work, what to try
  Agents                        Alt+2, tab agents: Sessions with your coding agents, Context, History, and each account
  Work                          Alt+3, tab work: Tasks (Handoff, All items), Documents, Scheduled jobs (Jobs, Templates),
                                Runs (Agent runs, Usage)
  Projects                      Alt+4, tab projects: every project; tab <project> opens one with its output, services and actions
  Code                          Alt+5, tab code: Changes (History, Branches, Review), Pull requests (Board), Tests (Test runs, Test health),
                                Checks (Audit, Governance, Findings), Releases
  Company                       Alt+6, tab company: People, Decisions, Assistants (Roles), Reports (History), Spending, Posts
  Settings                      Alt+7, tab settings: General, Access, Connections, Models, Server, Setup
  a part of a place             tab <place> <part>, such as tab code releases; a place opens on the part it was left on
  one project's changes         tab git <project>
The input
  the box at the foot of every screen says what Enter does there: command, ask <account>, or answer
  ask <text>                    from any screen, asks your default account
Keys
  Ctrl+K                       search places, sessions, projects, tasks and commands, and go there with Enter
  Alt+1 to Alt+7               open a place
  Ctrl+Left, Ctrl+Right        previous and next place
  Alt+Left, Alt+Right          previous and next part of the open place
  Alt+Up, Alt+Down             previous and next in the list down the left: projects, services, template groups, sessions
  F9                           clock in, or out; the button in the top row does the same
  Alt+N                        in an agent account: a new session; with several accounts, choose which
  Alt+Enter                    in an agent account: a new line in the message; a \\ at the end of the line does the same
  Shift+Tab                    in an agent account: let the session edit files, or stop that
  Esc                          in an agent account: stop the reply, or clear what is typed; Ctrl+Y brings it back
  PageUp, PageDown             scroll; End or follow returns to the newest line
  Shift+Left, Shift+Right      with wrap off, move a project's output sideways
  Tab                          on a project with nothing typed, choose from the commands its toolchain offers
  ?                             on an empty line, this list
  Up, Down                     on a screen that lists things, choose one; its details show beside it, or under it on a narrow screen
  Enter, Alt+letter            what the last row of that screen says it does to the chosen one
  /text                        on such a screen, shows only what matches; Esc shows all again
  Esc                          back to the Inbox; on the Inbox, leave (projects keep running)
  drag a project or an account  move it along its row; All and Context stay
  drag                         select and copy text (Windows: set ONECREW_MOUSE=1 to turn clicks on)
Commands only, with no screen of their own (they work on every screen)
  scripts, tasks, run           what a project can run, and run it; on a project tab, Tab picks from them
  logs <project> [n] [text]     a project's output, filtered; its own screen shows it live
  ports [project]               the ports and addresses each project names; free <port> says what holds one
  find <text>                   search a project's output; Ctrl+K and help search the commands
  !<command>                    anything else, run in the active project's folder (npm ci, docker compose up, rg)
Commands on a project
  wrap, expand <n>, copy <project>, free; help lists every command`;

export const HELP = `A command is typed bare here; "onecrew start" and "start" mean the same.

Projects (run, watch and test the projects of this workspace; Projects tab)
  status [--json]  every project: state, git changes, last output, its commands and tasks
  projects [list|add|remove|rename]  every project here; add one with its own start command
  repos  the repositories of this workspace
  up  start the projects set to start automatically (config set autoStart a,b)
  start [project|all] [opts]  start; no project means the default set; opts go to the project
  debug [project|all] [opts]  the same as start
  stop [project|all]  stop it and everything it started; in an agent tab, stop the reply
  restart [project|all]  stop, then start, keeping earlier answers
  rebuild [project|all]  restart from a clean build
  reload <project> [full]  hot reload or hot restart (Flutter r / R); reload alone restarts the product
  logs <name>[/service] [n] [text]  a project's output (or one service of it), optionally only lines holding the text
  mute <name>  stop printing its output live
  unmute <name>  print it again
  send <project> <text>  type into a running project (one character goes as typed)
  open <project> [address]  a running project in your browser, or its own launcher when it has one
  free [project] [port]  stop what holds a project's port, after asking
  ports [project] [--json]  the local ports and addresses each project names in its output and links
  cleanup [--yes]  find and stop processes left behind
  wait <seconds>  pause, for scripts
  use <project>|..|-  act on one project, so commands can leave its name out
  cd <project>  the same as use
  !<command>  run anything in the active project's folder, as a job
  sh <command>  the same as !
  shell [project]  an interactive shell in its own tab; Ctrl+] goes back
  copy <name> [lines]  put a project's last output lines on the clipboard
  rename <project> <new name>  call a project by your own name, everywhere
  folder [project]  open its folder in the file manager
  editor [project] [code|cursor|zed|subl|idea|studio|rider|devenv|xcode]  open it in an editor
  terminal [project]  a new terminal window in its folder
  task <project> <name> [args]  run one of a project's tasks in the background
  tasks [project]  list the tasks
  lint [project]  the lint task in the background
  build [project]  the build task in the background
  format [project]  the format task in the background
  scripts [project]  everything a project can run: package.json, VS Code tasks, Makefile, justfile, script files
  commands [project]  what its toolchain usually needs; lists, never runs
  run [project/script] [args]  run one script; with no argument, pick from a list
  test [project]  the project's test task in the background
  tests [--changed|--unit|--integration|--e2e|--all] [--only x] [--no-cache]  run the repository's tests by kind; a suite that passed on the same files is reused unless --no-cache
  tests list  the tests found
  tests advise  what to test next
  tests select [--base <ref>]  which suites and test files a change needs, and why
  tests flaky  tests that passed and failed on the same code
  tests coverage [--file <report>] [--update]  fail when coverage falls below the recorded floor
  tests history  earlier runs
  tests report  suites that grow slower, flaky and failing test files, how much was reused, and tests the choice missed
  checks list|run|start|status|wait  every project's checks, also in the background
  check [flags]  the repository's own check command
  devices [select <id>|forget <id>] [--json]  phones, tablets and emulators
  dev  the dev command found for each ecosystem
  exec <project> -- <command>  run a command in a project's folder
  perf capture <url>|analyze <folder>  browser performance evidence

Agents (your coding agent accounts, their sessions and the shared context; Agents tab)
  agent [list]  which agents are installed
  agent use <provider>  choose the default
  agent start <agent> [project]  open the agent's own screen
  agent login <agent>  sign in to it
  agent add <id> --command <program>  add your own agent
  agent observe|audit|pause|resume|interfere|redirect|modify|stop <run|last> [text]  drive a running agent; says unsupported where a provider cannot
  ask <text>  ask your default account, from any tab; its tab opens on the answer
  history [text]  every chat with any account, newest first; text finds one by its title or first request
  account add [<provider> --here|<name>]  add an account: the sign-in already on this computer, or one of its own
  account default <name>  the account that opens first and that ask goes to
  account list|discover|remove|enable|disable|login|verify  your accounts; a sign-in found on this computer is used only once you add it
  capacity record|warmup|install-statusline  limits per account
  sync push|pull|status  this repository's work map and settings, encrypted, through your onecrew account
  sync export|import <file> [--dry-run] [--keep|--take]  move your settings, accounts (no secrets), usage and history to another computer by file
  sync cloud on [--folder <dir>] [--device <name>]|off|status  keep this computer in step with your others through a shared folder or the platform store; archives leave encrypted
  sync now [--keep|--take]  sync with your other devices now; the daemon does it every 15 minutes when the passphrase is set
  runs [list|show|changes|plan|link|timeline|tool|events|cancel] <run|last>  agent runs: plan, changes, phases, tool calls, history, cancel; list counts them by group and takes --state <active|approval|blocked|completed|failed> and --q <words>
  runs team [--days 30]  what coding agents did for the company: runs, hours, commits, checks and cost by person, agent and repository
  runs share  add this repository's finished runs to the company's record; each run is also added as it ends
  runs export <run|last> [--out file | --endpoint url]  one run as an OpenTelemetry trace: printed, written to a file, or sent to your own collector (nothing is sent unless you name one)
  runs changes <run|last> --file <path>  that file's diff from the run's last request
  capabilities [provider]  what each provider supports
  models [prefer|preset|kinds|mode|explain]  which model does which kind of work
  route  which account and model a task would use
  dispatch "<task>"  run a task on the best account
  queue list|add|cancel|tick|watch  tasks waiting for capacity
  fleet run [--ready <n>] [--parallel <n>]  several agents at once, each in its own worktree and branch
  fleet compare <item> [--agents claude,codex]  the same item by several agents, side by side; you choose
  fleet fix [--pr] | status | clean  turn scheduled findings into checked branches; the last run; remove its worktrees
  budget set|unset <scope> [usd] | status | report  spending limits per run, day, week, month, project or model
  budget install-hook  stop the agent when a limit is spent
  packet "<goal>"  the context to hand to an agent outside this product
  usage report|kpi|audit|outcomes|budget|phase-budget|free-models|dashboard|import|otel|storage|sync  tokens and cost
  monitor [usage|otel|stop]  usage dashboard and receivers as background jobs
  reliability [weekly|roles|cases|record]  how agent runs went
  risk <command>|log  the risk tier of a command, and what was approved
  runplan new|add|show|approve|done  the structured plan of a run
  /  list the commands of this account
  /clear  start a fresh session
  /resume [n]  list sessions, or open one
  /delete [n]  delete a session, after asking
  /model [name|auto|default]  stay on one model, or use the one your list names for each kind of work
  /kind [kind]  the kind of work the next request is: plan, fix, review and so on
  /mode [ask|auto|pinned]  whether a task that suits another agent may go there
  /copy  put the agent's last reply on the clipboard, as it wrote it
  /switch <account>  carry this conversation on with another connected account; also in the details (Alt+I)
  /handover <agent|account> [task]  give a task to another agent; its result comes back here
  /thinking low|medium|high|default  how hard it thinks
  /usage  the account's usage
  /status  account, session and permissions
  /permissions  what the session may do
  /review  review your uncommitted changes
  /plan-with|/implement-with|/review-with <route>  the provider:model@account of one stage of this session; auto clears it
  /stages  show the stage routes of this session
  /staged <request>  plan, implement and review one request, each stage on its own route; plan and review only read
  /login  sign the account in
  /logout  sign it out
  session new [account]|<n>|delete <n>|delete older <days>d  start one, with the account you name; open or delete one, or delete every one not used for so long. In the list, + New session (Alt+N) asks which account and × deletes
  sessions show|hide  the list beside the conversation (Alt+S)
  details  what the open session changed, ran and used, beside it (Alt+I)
  steps  open or fold every run of steps (Alt+T)
  continue <session>  carry on any session of this repository in this account, from any provider
  note <text>  tell every agent and session this
  rules [list|add|show|on|off|remove|edit|target|until|set]  your own rules for agents, kept outside the repository: onecrew rules for the details
  deliver [targets|target|rule|test|log|flush|answers]  where results of jobs and roles arrive: onecrew deliver for the details
  qa pr <n>|--open|list  test pull requests on their own code, with the result on each: --post, --on <environment>
  qa env <environment> [--cases <names|tag:<tag>|all>] [--post]  test what runs in dev, test, staging or production; --post says it on GitHub, on the deployed commit
  qa auto on|off  test every open pull request by itself
  qa rework <n>  let an agent fix what failed on a pull request, and test it again
  qa flow  what follows a test: board column, labels, review and who does the rework
  qa ci  run the tests of pull requests on GitHub Actions
  qa [cases|plan|run|runs|show|setup]  test cases in plain words, carried out in a real browser with evidence for each step: onecrew qa for the details
  message "<text>" --to <who> [--about W-3|#12]  write to a colleague or a channel; --open <app> hands the words to your own app; message help
  social [plan|list|show|write|edit|approve|change|reject|pause|resume|tick]  company posts, planned, written from your documents and published only once approved: onecrew social for the details
  social app [set <platform> <client id>]  the company's own app on each social platform: where to register it, its return address, and keeping its secret
  social accounts [connect <account>|check|disconnect]  the company's social accounts, signed in through its own apps; tokens stay in this computer's secret store
  site check|scaffold|sitemap|leads|ai-visits  a website's visibility to search and AI readers, form attribution and AI visits, all local: onecrew site for the details
  hub report|signin|view|serve|audit  workspace summaries for the company hub, with no code or secrets, what each person may see of them, and the hub's TLS listener: onecrew hub for the details
  host serve|init|status|restore|connect|show|do|runs|sync|conversations|disconnect  one onecrew for the whole company on a server of yours, and this computer's connection to it, with everything it holds: onecrew host for the details
  chat <question>  ask about the company: its records, documents, code, and GitHub issues, pull requests and boards; answered from what you may read, with links to the places used. --new begins a new conversation; chat history, chat clear, chat agent
  chat <question> --as <assistant>  the same, answered by one of your assistants with its own instructions
  chat instructions ["<words>"|none] [--assistant <name>|--jobs]  how the chat, an assistant or the agents of your jobs work with you, in your own words
  scope [<scope>|..]  the company, department, product or project you are looking at; the Inbox, work map, runs and spend follow it
  edits on|off  whether it may change files
  allow <tool>  let this session use a tool
  sub <n>|off  show one sub-agent
  diff [<path>]  what this session's folder has uncommitted, or one file's diff
  window  the program's own screen in a separate window
  @<file>  name a file in your request; Tab completes it

${WORK_HELP}

${GIT_HELP}

${QUALITY_HELP}
  verification [record|history]  the verification state
  watch [scan|pause|resume|clear]  performance and security findings
  architect inspect|plan|apply  import cycles, layers and unused files
  changes start|show|save  what changed since a point
  schedule add|edit|list|run|remove|pause|resume  run checks and agent jobs at set times (add --template <name> starts from a template)
  schedule finish [<job>...] [--then shutdown|sleep|hibernate]  run jobs to the end, waiting through usage limits, then optionally power down; schedule cancel-power stops the countdown
  schedule dryrun <job>  the agent reads the work, changes nothing, and lists the steps, what needs a person and its options
  schedule decisions [<job>]  the open decisions; schedule decide <job> <decision> <number|words> answers one, --recommended takes the agent's picks
  schedule add --template <name> --task "<your task>" --at "once 2026-12-24 09:00"  a template says how, your task says what; once <date> <time> runs one time, the other forms recur
  schedule add|edit --model heavy|standard|light  a tier any provider answers to, or a model name; set per stage with --plan-with, --implement-with, --review-with (provider:model@account)
  schedule add|edit --repo <owner/name|url|path> --also <repo>,<repo>  work on a fresh GitHub clone or a local clone, and also change other repositories (each gets its own branch or draft pull request)
  schedule add <id> --briefing --prompt "<what it is about>" --at "<when>"  a report from what you may read; it changes nothing
  schedule copy <id> <new id>|undo <id>|changes [<id>]  the same job again, paused; put a job back as it was before its last change; the changes made
  schedule add|edit --title "<name>" --missed once|skip  what a job is called, and whether a run whose time passed is made up for
  schedule template use <name> [--answer <question>=<answer>] [--at "<when>"]  start a ready-made job; template list --for <department> shows those for one department
  schedule template share <name> [--with everyone|<department>]|hide|unhide <name>  share a ready-made job of your own, or hide a built-in one from others
  schedule template list|show|save|delete  ready-made job settings; schedule history --show <n> reads one run
  schedule serve [--runner <name>] [--every <seconds>] [--relay <folder>]  keep running what is due on a computer you control; --relay writes its role results to a shared folder
  schedule default-runner <name|off>  the one runner that runs jobs naming no runner; without it, every runner that serves the schedule runs them
  schedule check  is the schedule file valid, and would a job run on more than one runner
  schedule results <job> [<place>,...|none]  where a job's result goes: inbox, github:<owner/name>, drive:<folder>, slack, teams, telegram, whatsapp, discord; always sends it also when it found nothing
  feedback report|status|analyze|check  does a capability work for you

Screens and settings (the screen, the web and this computer)
  tab <name> [part]  open a place: inbox, agents, work, projects, code, company, settings; or one of its parts, or a project
  tab move <name> left|right|first|last|<n>  move a project or an account along its row (or drag it); the places keep their order
  tab reset  put projects and accounts back in their usual order
  home  the Inbox
  focus <project>  open that project's tab
  help  the commands for every day
  help <command>  what one command takes; it runs nothing, and so does <command> --help
  help keys  every place and key; ? on an empty line shows the same
  help about  the version, the plan and who makes it
  help advanced  every command, by area (this list)
  / [text]  search every command by name or description
  find <text>  search a project's output
  wrap on|off  wrap long output lines
  expand  show one long line in full
  mouse on|off  clicks and drag to copy
  theme [system|dark|light]  colours of the screen and the web; with no name, the next one
  clear  clear the screen; nothing running is touched
  cls  the same as clear
  ui open  start the web version if it is not running, and open it in your browser
  ui start|stop|status  the web version in your browser, on this computer only
  uninstall [--full] [--keep part,part] [--shared] [--yes]  remove OneCrew OS from this repository, whole or part by part (in a terminal)
  deck  the screen with every tab
  config list|get|set|unset  settings
  config models [prefer|preset]  which model each kind of work uses; the same as models
  daemon status|stop|restart  the background service
  jobs [stop <id>] [--json]  jobs, processes and schedules in one list
  workflow list|run  repeatable multi-step work
  style  how the agents are asked to write
  look [folder] [--html <file>]  what a repository runs, how it is tested and what stands out; writes nothing else
  trust [--yes]  the commands this repository would run on this computer, and a yes to run them; a changed one asks again
  setup  set up this workspace
  init [options]  find the code and companion repositories
  starter plan|apply|remove  starter files and launchers
  storage info|migrate|plan  storage adapters, and which provider holds each kind of company information (plan show|default solo|team|set <category>=<provider>)
  upgrade  update OneCrew OS to the newest version; one that does not start is undone
  upgrade --check  whether there is a newer version, and what it changes
  upgrade --to <version>|--back  a certain version, or the one before
  upgrade --checks on|off  look for a new version once a day [on]
  plan [upgrade]  the plan on this machine, or the work plan of an item
  login  link this computer to your onecrew account, for sync, share links and paid modules
  license [status|refresh|sign-out]  the account and paid modules on this computer
  modules [list|sync|trust|add|remove]  built-in modules, paid ones, and those of publishers you trust
  completion <shell>  tab completion for your shell
  down  stop everything and the service
  quit  leave; projects and agent sessions keep running
  exit  the same as quit

Business (products, decisions and documents)
  biz [status]  products and what needs attention
  biz check [--all]  check the business records
  biz decisions [product] [--proposed]  decisions
  biz dataroom <product>  what an investor would read
  biz new product <slug> [--name N] [--owner R]  a new product
  biz new decision <product> <title>  a new decision
  biz new research <product> <title>  new research
  biz models  the models that can be run
  biz run <product> [model]  run a model
  biz templates  the document templates
  biz fill <file> Key=Value  fill a template
  founder model <product> [--months 24]  runway, break-even and customers needed, from your sourced numbers
  founder readiness <product>  how ready the data room is, and what is missing
  founder pack investor|launch <product>  draft a pack from what your files say; gaps stay marked missing
  founder playbook [list|show <id>|start <id> <product>]  idea-to-business playbooks

Structure (what each folder is)
  structure  what each folder is (app, package, supporting, tooling, tests, infra, docs), with the evidence
  structure record [--set path=kind,...] [--yes]  save the classification after you confirm it
  structure new <kind> <name>  where a new project of that kind goes

Roles and the Inbox (roles that work in the background; nothing is written until you approve it)
  inbox [--all]  what the roles found, most severe first, then newest
  inbox show <id>  the item, its evidence and what approving creates or sends
  inbox approve <id> [--yes] [--to issue|document|drive|chat]  shows what it creates or sends and where; with --yes does it once
  inbox reject <id> [--reason "<why>"]  not useful: remove it; it comes back only if it gets worse
  inbox return <id> --reason "<what to change>"  send it back to the assistant that wrote it
  inbox pause <id> [--for 3d|1w|2m|always] [--only same|target|kind|place]  not now: keep it, or everything like it, out of the Inbox
  inbox paused  what is paused, and until when
  inbox resume <pause>  end a pause; what it held is back
  inbox done <id>  mark it as done: nothing is created or sent, and it leaves the open items
  inbox send <id> <place>,...  send a report on: github:<owner/name>, drive:<folder> or a chat app
  role [list]  every role, when it runs, whether it is on and what it still needs
  role show <name>  what it reads, may produce and spend
  role schedule <name> ["weekdays 09:00"|"weekly mon 09:00"|"every 6h"|manual|usual]  when an assistant runs; manual is only when somebody asks, usual is its own time
  role customize <name> [--instructions "<words>"] [--account <id>] [--model <name>] [--effort low|medium|high]  what your company asks of an assistant and what it works with
  role results <name> [<place>,...|none]  where the results of an assistant also go
  role on|off <name>  switch a role on or off: on schedules it, off removes its job and keeps its findings
  role on <name> --connect [--repository <owner/name>]... [--objective "<text>"]... [--month-budget <amount> [--spent-in <YYYY-MM=amount>]...]  connect what a role uses, give it what it asks for and switch it on, in one step
  role connect|disconnect <source|output>  say what this workspace has connected
  role connect|disconnect <source|output> --runner <name>  say what a runner has connected for itself
  role place <name> <runner|here>  run a role on your own server or the platform runner; refused when the runner lacks its connections
  role export  on a runner: its findings, Inbox items and runs as JSON
  role import <file>  bring a runner's export into this Inbox without adding a finding twice
  role relay [<folder>|off]  read every runner's results from a shared folder by themselves
  role pull  read the relay folder now
  role run <name>  run a role now, by the engine or through your coding agent, read-only
  role repositories [<owner/name>...|none]  show or replace the GitHub repositories the roles read
  role watch [--runner <name>]  start the roles that listen for CI failures, releases and labels, once per event
  role prompt <name>  the prompt an agent role is given
  role record <name> <output.json> [--spent <dollars>]  store an agent role's answer and its cost after checking it
  role eval --agents  score the agent roles on planted problems against their baseline; it spends tokens
  role runs  every run, its outcome and why
  role spend  this month's spend per role against its budget, and how its runs ended
  role setup  pick roles for a company like yours, in propose mode with a starter budget
  role objectives  show or replace what the company works toward

Company OS (people, access, decisions, repositories, Drive; start with company setup)
  company setup [--yes] [--part <1-7>]  set up Company OS step by step: you as owner, your GitHub organization, departments, knowledge repositories, sign-in, Drive and where records live; run it again to carry on
  company decision propose "<title>" --action <kind> [--artifact <file>] --as <id>  record a proposal; an agent adds --agent
  company decision approve|reject <id> --reason "<why>" --as <id> [--authority <profile>]  only a person, and the proposer only where the company lets one owner decide
  company decision list|show <id>|supersede <old> <new>|import "<title>" --source <ref>  an approval is stale when its artifact changed
  company people add <id> --github-id <n> --login <l> --email <e> --department <d> --position <p> --authority <profile>  an employee, matched by GitHub user id
  company people move <id> [--department <id>] [--position <title>] [--manager <id|none>] --as <id>  where a person sits; their authority and access do not change
  company department list|show <id>|add "<name>" [--lead <id>] [--person <id>]...|rename <id> "<name>"|lead <id> <person|none>|remove <id> [--move-to <id>] --as <id>  departments, who leads each and who is in it
  company people contact <id> --slack|--telegram|--teams|--whatsapp <their id>|none --as <id>  who they are in a chat service, so an answer given there is theirs
  company people list|show <login|id>|import <org-snapshot.json>  who they are and what the imported teams give them
  company people import --org <org>  read the teams, members and repositories from GitHub with your gh sign-in
  company people sync --org <org> --department <d> [--by-team] --position <p> --as <id>  read the organization, add the members who are not here yet and onboard those whose teams are known
  company department standard [<id>...] [--yes --as <id>]  the usual departments and which you have; --yes adds those that are missing
  company department place [<person>...] [--yes --as <id>]  people whose position or GitHub team points to another department; --yes moves them
  company people invite <email> --org <org> --department <d> --position <p> [--team <slug>]... --as <id>  GitHub emails the invitation with those teams; sync adds them once they accept
  company people whoami  the employee your GitHub sign-in belongs to; --as me acts as them
  company people onboard <id> --team <slug>... --repo owner/name=<permission>... --as <id>  give a hire their GitHub access on their approved decision, and read each grant back
  company people offboard <id> --as <id> [--transfer-to <id>]  propose it; then, once approved, offboard <id> --decision <D-id> passes their open issues on, revokes teams and direct repository access, and checks each
  company repos discover --org <org>  list the organization's repositories; nothing is connected
  company repos list|inspect <repo>|of <department:x|project:x>  the inventory, one repository's likely role, a unit's repositories
  company repos connect <repo> --to department:<x>|project:<x> [--role source|documentation|restricted] --as <id> [--yes]  show the link, then write it only with --yes; documentation marks company knowledge
  company repos access [<owner/name>] [--team <slug>|--person <login>|--everyone --level none|read|write|maintain|admin --as <id> [--yes]]  who can open a repository on GitHub, what to close, and changing it
  company signin status|require --as me|optional --as me  whether people must prove who they are with their GitHub sign-in
  company hiring status|one --as <id>|two --as <id>  how many people a hire needs: any one company owner, or two
  company records [move --yes]  where the company's records are kept, and moving what is still in this product to the company repository
  company settings [set <key> "<value>"... --as <id>]  the company's name, its rules for people and what its assistants work from, the same as General in the browser
  company scope list|add|repo|policy|show|check|import|answer  departments, products and projects, and the most each may reach
  company documents [list [<folder>]] [--as <id>]  the company documents you may open
  company documents pull [<folder>] [--to <folder>]  download the ones you may open, and no others
  company documents move <from> <to> [--yes]  show what moving a folder changes, then do it with --yes
  company access [show]  who may open which company documents, and by whose rule
  company access give <folder|all> <who> <view|edit|manage> [--until <date>]  open a folder or file to everyone, a role:, a department:, a team: or a person:
  company access end <rule>|apart <folder> on|off  end a rule, or keep a folder closed to the rules above it
  company access for <person>  everything one person can open, and why
  company access suggestions [<person>]|accept <id>...|all|hide <id>  what to give and what to close for each person's role, and doing it
  company access requests|ask repo|drive <name> <level> --why "<reason>"|withdraw <id>|answer <id> yes|no  ask a company owner for access, and answer those who ask
  company access google <email> [--for <person>]  the Google account someone opens the Drive with, when it is not their work email
  company access drive [give <folder|address> <who> <view|edit> [--until <date>]|end <id>]  what was given in the company Drive beside the structure
  company access github [read|give <repo> <person> <level> [--until <date>]]  who reaches each repository of the organization, and one person's own access
  company authority  who approves each kind of decision here
  company objective add "<title>" --rank <n>|list|rank|owner|due|done|drop  what the company works toward
  company drive status|layout [--as <id>]  which Drive is connected, its folders and who may open each
  company drive setup --root <folder-id>|map <key> <folder-id>  create the missing folders under the shared one, or use one you have
  company connector list|places|items|read|changes|add <tool> --as <id>  the tools the company connected (Drive, Slack), as that person sees them; company connector help
  company drive files|check <file-id> [--write] --as <id>  what a person may open in the Drive, checked now
  company drive export timeclock [--week <date>] --as <id>  write a week's hours as a Sheet in the HR folder
  company assets inventory [--repo <owner/name>]  read existing GitHub docs and open issues, classify them, report duplicates and conflicts; writes ASSET_INVENTORY.md and MIGRATION_REPORT.md
  company assets report|publish --into <checkout> [--as <id>] [--yes]  rewrite the reports, or copy records ready to publish with a link to their source; originals are never changed

Project board (what the status says against what really happened)
  board [reconcile] [--strict] [--json]  the moves the board is missing: pull requests, checks, merges
  board overview  open issues by status with the state each stands for, then the missing moves
  board doctor  what would make a board command refuse or a move fail: mapping, gh scope, statuses, workflows, label
  board status <issue>  one issue: its status, its linked pull requests and what would move it
  board apply [--yes]  write the missing moves  ·  board move <issue> <status> [--force] [--yes]  one by hand
  board map [<state> <status|none>|--auto] [--yes]  which status each state moves to; only statuses the project has
  board templates  ·  board create <template> --owner <owner> [--yes]  a new project from a ready-made board
  board template <template|own> [--yes]  what an existing project lacks of a template, made with --yes
  board hidden  cards a view leaves out for a missing value  ·  board release <tag> [--yes]  what a release delivers moves to released
  board --project <owner>/<number>  report without a mapping file, with the default status names

Capability kickstart
  kickstart  the capabilities that fit this project: push notifications, store release, sign-in, payments, a pitch deck, a pilot
  kickstart show <id>  what it is for, the steps and the sources  ·  kickstart plan <id>  write the steps as a checklist

Architecture advice
  advise --team solo|small|large --domain simple|rich --deploy together|independent --features few|many  recommend one architecture, with reasons
  advise ... --save  keep it as a decision record  ·  --scaffold --yes  create the starting folders and docs

Search (the passages in this repository that answer a question)
  search "<question>" [--as <id>] [--limit n] [--json]  the passages that best answer a question, one per file, with path, commit and date; --as limits it to what that person's teams may read
  index status|build [--full]  the last indexed commit and the files changed since; build brings the index up to date

Time and leave (clocking in, weekly timesheets and leave; you are who you signed in as, and --as <id> names somebody by hand)
  me  your hours and leave, what waits for your decision, and the repositories and people you can reach
  clockin [--project <name>]  start your working day now
  clockout  end it
  timesheet [--week YYYY-MM-DD] [--for <id>]  a week's sessions, hours and approval status
  timesheet submit|pending|status  send your week for approval, see weeks waiting for you, or whether you are clocked in
  timesheet approve|reject <id> [--week ...] [--reason "..."]  decide a submitted week, as their manager or a lead
  timesheet correct <session> [--in HH:MM] [--out HH:MM] --reason "..."  change a session; the old time is kept
  hr leave request --from YYYY-MM-DD --to YYYY-MM-DD [--kind <word>] [--reason "..."]  ask for leave
  hr leave list|pending [--for <id>]  your requests, or the ones waiting for your decision
  hr leave approve|reject|cancel <request> [--reason "..."]  decide a request as their manager or a lead, or withdraw your own

Docs (capability records)
  docs feature new <name> [--page]  create a capability record, and with --page a public stub
  docs feature update <name> [--status "text"]  set the status and stamp the review date
  docs feature list [--missing]  every record with its status and age

Assets (brand kit, icons and videos)
  assets  brand kit, icons and videos at a glance
  assets init --name "..."  make logo, icons and social images
  assets export  PNG and ICO files
  assets video  the videos

Closing this window never stops running projects or agent sessions. quit leaves; down stops everything.`;
