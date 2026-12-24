/**
 * A coding agent's own subcommand, run behind the Agents tab: its output is handed back line by line and a line typed in
 * the tab is given to it, so signing in and the like never leave the product.
 */
import { spawn } from 'node:child_process';
import { invocation, which } from '../agents/providers.ts';
import type { PaneProvider } from './adapters.ts';
import { CODEX_USAGE, codexUsage } from './codex-usage.ts';

export interface Running { send(line: string): void; stop(): void; done: Promise<number> }
export type Runner = (provider: PaneProvider, args: string[], cwd: string, env: NodeJS.ProcessEnv, said: (lines: string[]) => void) => Running;

export const runInside: Runner = (provider, args, cwd, env, said) => {
  let child: ReturnType<typeof spawn> | null = null;
  let stopped = false;
  const done = (async () => {
    const path = await which(provider);
    if (!path) { said([`${provider} is not installed. See: onecrew agent`]); return 127; }
    if (stopped) return 130;
    const run = invocation(path, args);
    child = spawn(run.file, run.args, { cwd, env: { ...env, NO_COLOR: '1' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const read = (chunk: Buffer) => said(chunk.toString('utf8').replace(/\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)|\u001b\[[\d;?]*[A-Za-z]/g, '').split(/\r?\n|\r/).filter((l) => l.trim()));
    child.stdin!.on('error', () => undefined);
    // A command given with -p reads no input, and waits for it to end.
    if (args[0] === '-p') child.stdin!.end();
    const asksLimits = provider === 'codex' && args[0] === CODEX_USAGE[0];
    let answered: number | undefined;
    if (asksLimits) {
      const take = codexUsage((m) => child!.stdin!.write(`${JSON.stringify(m)}\n`), said);
      let held = '';
      const slow = setTimeout(() => { said(['codex did not answer in 30 seconds']); child!.kill(); }, 30_000);
      child.on('close', () => clearTimeout(slow));
      child.stdout!.on('data', (chunk: Buffer) => {
        const lines = (held + chunk.toString('utf8')).split('\n');
        held = lines.pop()!;
        for (const line of lines) if (answered === undefined && line.trim()) { answered = take(line); if (answered !== undefined) child!.stdin!.end(); }
      });
    } else {
      child.stdout!.on('data', read);
      child.stderr!.on('data', read);
    }
    return new Promise<number>((resolve) => {
      child!.on('error', (err) => { said([err.message]); resolve(1); });
      child!.on('close', (code) => resolve(asksLimits ? answered ?? 1 : code ?? 1));
    });
  })();
  return {
    done,
    send: (line) => { child?.stdin?.write(`${line}\n`); },
    stop: () => { stopped = true; child?.kill(); },
  };
};

/** What a slash command is for a program that does not answer it in a conversation: its own subcommand, or nothing. */
export function subcommand(provider: PaneProvider, name: string, args: string[]): string[] | null {
  if (name === '/login' || name === '/logout') return provider === 'claude' ? ['auth', name.slice(1)] : provider === 'codex' ? [name.slice(1)] : null;
  // The program's own usage command, so no model is asked and nothing is counted as a turn.
  if (name === '/usage') return provider === 'claude' ? ['-p', '/usage', '--no-session-persistence'] : provider === 'codex' ? CODEX_USAGE : provider === 'opencode' ? ['stats'] : null;
  if (provider === 'claude') return null;
  if (name === '/mcp') return ['mcp', ...(args.length ? args : ['list'])];
  if (provider === 'codex' && name === '/doctor') return ['doctor', ...args];
  return null;
}
