/**
 * Runs a program attached to this terminal: the one implementation the console, the deck and one-shot commands share.
 */
import { spawn } from 'node:child_process';

export function runInTerminal(cmd: string, args: string[], cwd: string, report: (text: string) => void, env?: NodeJS.ProcessEnv): Promise<void> {
  return new Promise<void>((done) => {
    const child = spawn(cmd, args, { cwd, stdio: 'inherit', ...(env ? { env } : {}) });
    child.on('error', (err) => { report(`could not run ${cmd}: ${err.message}`); done(); });
    child.on('exit', (code) => {
      if (code) report(`the command ended with code ${code}; its own output is on the terminal screen (in the deck: Esc)`);
      done();
    });
  });
}

/**
 * Modes a full-screen program may leave on when it ends badly, switched off again: bracketed paste, focus reports,
 * mouse reports, the kitty keyboard flags it pushed, and a hidden cursor. Left on, each one turns later key presses
 * into escape codes that show up as typed text.
 */
export const MODES_OFF = '\u001b[?2004l\u001b[?1004l\u001b[?1006l\u001b[?1003l\u001b[?1002l\u001b[?1000l\u001b[<u\u001b[?25h';

/** The parts of stdin used here, so a test can pass a stand-in. */
export interface Keyboard {
  isTTY?: boolean;
  setRawMode?: (on: boolean) => unknown;
  pause: () => unknown;
  resume: () => unknown;
  on: (event: 'data', listener: (chunk: unknown) => void) => unknown;
  off: (event: 'data', listener: (chunk: unknown) => void) => unknown;
}

export interface HandOptions {
  input?: Keyboard;
  output?: { isTTY?: boolean; write: (text: string) => unknown };
  /** Where Ctrl+C arrives as a signal (process). */
  signals?: Pick<NodeJS.EventEmitter, 'on' | 'off'>;
  platform?: NodeJS.Platform;
  /** How long to read and drop input left over after the program ends. */
  settleMs?: number;
}

/**
 * Gives the keyboard and the screen to another program for the length of `body`. The caller must have stopped its
 * own reading first (closed its readline); this stops the stream, so no key is split between the two, and keeps a
 * Ctrl+C meant for the program from ending this one. Afterwards it switches off what the program may have left on and
 * drops what is still waiting to be read: answers the terminal sends to a program's questions can arrive after it ends.
 */
export async function handTerminal<T>(body: () => Promise<T>, o: HandOptions = {}): Promise<T> {
  const input = o.input ?? process.stdin;
  const output = o.output ?? process.stdout;
  const signals = o.signals ?? process;
  const names = (o.platform ?? process.platform) === 'win32' ? ['SIGINT', 'SIGBREAK'] : ['SIGINT'];
  const ignore = () => undefined;
  if (input.isTTY) input.setRawMode?.(false);
  input.pause();
  for (const n of names) signals.on(n, ignore);
  try { return await body(); }
  finally {
    try {
      const drop = () => undefined;
      if (input.isTTY) input.setRawMode?.(true);
      // With raw input on: Windows passes a change of the mouse on only then.
      if (output.isTTY) output.write(MODES_OFF);
      input.on('data', drop);
      input.resume();
      await new Promise((r) => setTimeout(r, o.settleMs ?? 150));
      input.off('data', drop);
      input.pause();
      if (input.isTTY) input.setRawMode?.(false);
    } finally { for (const n of names) signals.off(n, ignore); }
  }
}
