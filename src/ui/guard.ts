/**
 * The small process above the workspace screen. A program that is killed cannot put its terminal back: the terminal goes
 * on reporting the mouse, and the shell shows each report as typed text. This one starts the screen, waits, and when it
 * ended without tidying up does that, says so, and keeps the exit code in `crash.log`.
 */
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { dataHome } from '../core/paths.ts';
import { MOUSE_OFF } from './tabs.ts';

/** The screen's own exit after a fault: the terminal is already as it was, and the fault is printed. */
export const TIDIED = 70;
export type Note = { screen: boolean } | { again: string };

const FLAG = 'ONECREW_GUARDED';
/** Read once and taken out, so a onecrew started in a shell inside the workspace gets a guard of its own. */
const guarded = process.env[FLAG] === '1' && typeof process.send === 'function';
delete process.env[FLAG];

/** Tells the process above, where there is one; says whether there is. */
export function tellGuard(note: Note): Promise<boolean> {
  if (!guarded || !process.connected) return Promise.resolve(false);
  return new Promise((done) => { process.send!(note, undefined, undefined, (err: Error | null) => done(!err)); });
}

/** Whether these arguments open the workspace, which takes over the terminal. */
export function opensScreen(args: readonly string[]): boolean {
  const rest = args[0] === '-C' ? args.slice(2) : args;
  return !rest.length || rest[0] === 'deck' || rest[0] === 'console';
}

/** What is said when the screen was ended from outside, and nothing when it ended by itself. */
export function endedBy(screen: boolean, code: number | null, signal: string | null): string | undefined {
  if (!screen || (!signal && (code === 0 || code === TIDIED))) return undefined;
  return signal ?? (code! > 0xffff ? `0x${code!.toString(16)}` : `exit code ${code}`);
}

const TIDY = `${MOUSE_OFF}\u001b[?2004l\u001b[?7h\u001b[?25h\u001b[0m\u001b[?1049l`;

/** Takes reports already on their way, which the shell would show as typed text, and gives normal typing back. */
async function drain(): Promise<void> {
  const { stdin } = process;
  if (!stdin.isTTY) return;
  const drop = (): void => undefined;
  stdin.setRawMode(true);
  stdin.on('data', drop).resume();
  await new Promise((r) => setTimeout(r, 200));
  stdin.setRawMode(false);
  stdin.off('data', drop).pause();
}

export async function runGuarded(entry: string, args: readonly string[]): Promise<number> {
  let graphics: string | undefined;
  // An interrupt sent to every program of the window is not for this one, nor for the screen, which reads Ctrl+C as a key.
  for (const s of ['SIGINT', ...(process.platform === 'win32' ? ['SIGBREAK' as const] : [])] as const) process.on(s, () => undefined);
  for (;;) {
    let screen = false, again: string | undefined;
    const child = spawn(process.execPath, [...process.execArgv, entry, ...args], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'], env: { ...process.env, [FLAG]: '1', ...(graphics === undefined ? {} : { ONECREW_GRAPHICS: graphics }) } });
    child.on('message', (n: Note) => { if ('screen' in n) screen = n.screen; else again = n.again; });
    const pass = (s: NodeJS.Signals) => { child.kill(s); };
    process.on('SIGTERM', pass).on('SIGHUP', pass);
    const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((done, fail) => { child.once('error', fail); child.once('close', (c, s) => done([c, s])); });
    process.off('SIGTERM', pass).off('SIGHUP', pass);
    const how = endedBy(screen, code, signal);
    if (how) {
      process.stdout.write(TIDY);
      await drain();
      try { mkdirSync(dataHome(), { recursive: true }); appendFileSync(join(dataHome(), 'crash.log'), `${new Date().toISOString()} the workspace screen was ended from outside: ${how}\n`); } catch { /* the message below still says it */ }
      process.stderr.write(`OneCrew OS was closed by something outside it (${how}). Your projects keep running. Open it again with: onecrew\n`);
      return 1;
    }
    if (again === undefined) return code === TIDIED ? 1 : code ?? 1;
    graphics = again;
  }
}
