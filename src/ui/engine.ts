/**
 * The agent, usage and licensing commands inside the console and the deck, and `monitor`. They are the same commands
 * as on the command line, run as `onecrew ...` so there is one implementation. Interactive ones get the terminal; the
 * long-running dashboard and receiver run as background jobs, visible in the deck and stopped like any project.
 */
import { openAddress } from '../core/social/loopback.ts';
import { spawn } from 'node:child_process';
import { AGENT_VERBS } from '../core/agents/cli.ts';
import { AGENTOPS_VERBS } from '../core/agentops/cli.ts';
import type { EntryView, StatusView } from '../core/protocol.ts';
import { BUILTIN_MODULES } from '../core/modules/builtin.ts';
import { MODULE_VERBS } from '../core/modules/cli.ts';
import type { Ctx } from './commands.ts';
import { onecrewEntry } from '../core/entry.ts';

export { onecrewEntry };

/** `sync` is not here: the deck answers it itself, for both the module's commands and personal sync. */
export const ENGINE_VERBS = new Set<string>(['checks', 'schedule', 'style', 'upgrade', 'workflow', ...AGENT_VERBS, ...AGENTOPS_VERBS, ...MODULE_VERBS, ...BUILTIN_MODULES.map((m) => m.id).filter((id) => id !== 'sync')]);

/** Commands that talk to a person directly and so need the terminal itself. */
const needsTerminal = (words: string[]): boolean =>
  (words[0] === 'agent' && (words[1] === 'start' || words[1] === 'login' || words[1] === 'install' || (words[1] === 'task' && words.includes('--here')))) || (words[0] === 'account' && words[1] === 'login') || words[0] === 'login';

/** Commands that never end by themselves. */
const neverEnds = (words: string[]): 'dashboard' | 'otel' | 'watch' | null => {
  if (words[0] === 'usage' && (words[1] === 'dashboard' || words[1] === 'otel')) return words[1];
  return words[0] === 'queue' && words[1] === 'watch' ? 'watch' : null;
};

export async function runEngine(ctx: Ctx, words: string[]): Promise<void> {
  const long = neverEnds(words);
  if (long) return startJob(ctx, long === 'watch' ? 'monitor:queue' : `monitor:${long}`, words, long === 'dashboard' ? dashboardUrl(words) : null);
  if (needsTerminal(words)) {
    if (!ctx.runAttached) return ctx.out(`'${words.join(' ')}' needs the terminal itself, and there is none here. Run it in a terminal: onecrew ${words.join(' ')}`);
    return ctx.runAttached(process.execPath, [onecrewEntry(), ...words], ctx.client.root);
  }
  await new Promise<void>((done) => {
    const child = spawn(process.execPath, [onecrewEntry(), ...words, ...(ctx.json ? ['--json'] : [])], { cwd: ctx.client.root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', (d: Buffer) => { text += d.toString(); });
    child.stderr.on('data', (d: Buffer) => { text += d.toString(); });
    child.on('error', (e) => { ctx.out(`could not run: ${e.message}`); done(); });
    child.on('close', (code) => {
      if (text.trim()) ctx.out(text.trimEnd());
      if (code && !ctx.interactive) process.exitCode = code;
      done();
    });
  });
}

const dashboardUrl = (words: string[]): string => {
  const at = words.indexOf('--port');
  return `http://127.0.0.1:${at >= 0 ? Number(words[at + 1]) || 7433 : 7433}/`;
};

async function startJob(ctx: Ctx, name: string, words: string[], url: string | null): Promise<void> {
  const status = await ctx.client.call<StatusView>('status');
  if (status.entries.some((e) => e.name === name && e.state === 'running')) ctx.out(`${name} is already running.`);
  else {
    const quoted = words.map((w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : JSON.stringify(w))).join(' ');
    await ctx.client.call<EntryView>('runCommand', { name, dir: ctx.client.root, command: `node "${onecrewEntry()}" ${quoted}`, env: { ...process.env } });
    ctx.out(`started ${name} in the background (logs ${name}; stop ${name})`);
  }
  if (url) {
    ctx.out(`open: ${url}`);
    if (ctx.interactive) openBrowser(url);
  }
}

export const openBrowser = openAddress;

/** `monitor [usage|otel]` starts a view; `monitor stop` stops every one of them. */
export async function monitor(ctx: Ctx, rest: string[]): Promise<void> {
  const what = rest[0] ?? 'usage';
  if (what === 'usage' || what === 'dashboard') return runEngine(ctx, ['usage', 'dashboard', ...rest.slice(1)]);
  if (what === 'otel') return runEngine(ctx, ['usage', 'otel', ...rest.slice(1)]);
  if (what === 'stop') {
    const status = await ctx.client.call<StatusView>('status');
    const names = status.entries.filter((e) => e.name.startsWith('monitor:') && e.state === 'running').map((e) => e.name);
    if (!names.length) return ctx.out('no monitor is running.');
    await ctx.client.call('stop', { names });
    return ctx.out(`stopped ${names.join(', ')}`);
  }
  ctx.out('monitor [usage]   the agent usage dashboard in your browser\nmonitor otel      receive Claude Code telemetry\nmonitor stop      stop them');
}
