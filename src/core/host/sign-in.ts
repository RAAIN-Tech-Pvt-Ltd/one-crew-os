/**
 * A program's own sign-in, held for a web page. GitHub's and the coding agents' sign-ins are made for a terminal: they
 * print an address and a code, or ask for one. This runs the program, reads those from what it prints and tells the page
 * what the person has to do next, so nobody works in a terminal to sign in. The password never comes here.
 */
import { loadShellDeps, release, type ShellDeps } from '../shell/pty.ts';
import type { Launch } from './members.ts';

export type SignInState = 'starting' | 'waiting' | 'checking' | 'done' | 'failed';
export interface SignInView {
  state: SignInState;
  /** The page to open, and the code to type there. */
  url?: string;
  code?: string;
  /** The page gives a code that has to come back here. */
  asksCode?: boolean;
  problem?: string;
}

/** Only the sign-in pages of the programs that are run: what a program prints is not a reason to open any address. */
const HOSTS = ['github.com', 'claude.ai', 'claude.com', 'anthropic.com', 'openai.com', 'chatgpt.com'];
const known = (address: string): boolean => {
  try { const u = new URL(address); return u.protocol === 'https:' && HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`)); } catch { return false; }
};

export const plainText = (t: string): string => t
  .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b\[[\d;?]*[ -/]*[@-~]|\u001b[()][A-Z0-9]|\u001b[=>78]/g, '')
  .replace(/\r\n?/g, '\n');

/** What the program's words so far ask of the person. */
export function readSignIn(printed: string): Pick<SignInView, 'url' | 'code' | 'asksCode'> {
  const text = plainText(printed);
  const url = [...text.matchAll(/https:\/\/[^\s"'<>]+/g)].map((m) => m[0].replace(/[).,…]+$/, '')).find(known);
  const code = /\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/.exec(text.replace(/https:\/\/\S+/g, ''))?.[1];
  return { ...(url ? { url } : {}), ...(code ? { code } : {}), ...(!code && /paste (?:the |your )?(?:authorization )?code/i.test(text) ? { asksCode: true } : {}) };
}

/** The program's last words, for a person: no drawing, no empty lines, nothing that looks like a code or a token. */
function lastWords(printed: string): string {
  const lines = plainText(printed).split('\n').map((l) => l.trim()).filter((l) => l && !/^[\W_]+$/.test(l) && !/https:\/\/|one-time code|clipboard|xclip|paste code/i.test(l));
  return lines.slice(-2).join(' ').replace(/\b[\w-]{30,}\b/g, '…').slice(0, 300);
}

/** GitHub's code lasts fifteen minutes; nothing waits longer than that. */
const LASTS_MS = 15 * 60_000;

interface Running { pty?: ReturnType<ShellDeps['spawn']>; printed: string; view: SignInView; timer?: NodeJS.Timeout }

export class SignIns {
  private readonly all = new Map<string, Running>();
  private readonly load: () => Promise<ShellDeps | string>;
  /** Called when a sign-in ends, however it ended. */
  private readonly ended: () => void;
  constructor(o: { load?: () => Promise<ShellDeps | string>; ended?: () => void } = {}) {
    this.load = o.load ?? loadShellDeps;
    this.ended = o.ended ?? (() => {});
  }

  view(key: string): SignInView | undefined { return this.all.get(key)?.view; }

  /** Starts it again from the beginning: a code left from an earlier try is no use. */
  async start(key: string, l: Launch): Promise<SignInView> {
    this.cancel(key);
    const run: Running = { printed: '', view: { state: 'starting' } };
    this.all.set(key, run);
    const failed = (problem: string): SignInView => (run.view = { state: 'failed', problem });
    const deps = await this.load();
    if (this.all.get(key) !== run) return run.view;
    if (typeof deps === 'string') return failed(`The sign-in cannot run on this server: ${deps}`);
    let pty: ReturnType<ShellDeps['spawn']>;
    // Wide, so a long address is printed on one line and is read whole.
    try { pty = deps.spawn(l.command, l.args, { name: 'xterm-256color', cols: 1000, rows: 50, cwd: l.cwd, env: { ...l.env, TERM: 'xterm-256color', NO_COLOR: '1' } }); } catch (e) { return failed((e as Error).message); }
    run.pty = pty;
    pty.onData((d) => {
      run.printed = (run.printed + d).slice(-50_000);
      if (run.view.state !== 'starting' && run.view.state !== 'waiting') return;
      const seen = readSignIn(run.printed);
      if (seen.url) run.view = { state: 'waiting', ...seen };
    });
    pty.onExit((e) => {
      clearTimeout(run.timer);
      release(pty, true);
      if (this.all.get(key) !== run) return;
      if (e?.exitCode === 0) run.view = { state: 'done' };
      else failed(lastWords(run.printed) || 'The sign-in ended before it was approved.');
      this.ended();
    });
    run.timer = setTimeout(() => {
      if (this.all.get(key) !== run) return;
      this.cancel(key);
      this.all.set(key, { printed: '', view: { state: 'failed', problem: 'The code has expired. Start again for a new one.' } });
    }, LASTS_MS);
    run.timer.unref();
    return run.view;
  }

  /** The code the page gave the person, for a program that asks for it. */
  answer(key: string, code: string): SignInView {
    const run = this.all.get(key);
    const c = code.trim();
    if (!run?.pty || run.view.state !== 'waiting' || !run.view.asksCode) throw new Error('This sign-in is not waiting for a code. Start it again.');
    // One line of printable text: it is typed into a program.
    if (!/^[\x21-\x7e]{4,2000}$/.test(c)) throw new Error('That is not the code. Copy it from the page again.');
    run.view = { ...run.view, state: 'checking' };
    // What it says from here on is about the code.
    run.printed = '';
    run.pty.write(`${c}\r`);
    return run.view;
  }

  cancel(key: string): void {
    const run = this.all.get(key);
    this.all.delete(key);
    clearTimeout(run?.timer);
    if (run?.pty) release(run.pty, false);
  }

  /** Ends those whose key this says no to, such as a session that is over. */
  keep(valid: (key: string) => boolean): void { for (const k of [...this.all.keys()]) if (!valid(k)) this.cancel(k); }
  stop(): void { this.keep(() => false); }
}
