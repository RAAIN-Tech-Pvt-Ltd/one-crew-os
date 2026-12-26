/**
 * An interactive shell inside the deck: node-pty runs it and @xterm/headless keeps its screen. Both are optional
 * packages, so the rest of the product works without them; when missing they are installed, saying so.
 */
import { spawn as run } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { invocation, which } from '../agents/providers.ts';
import { INSTALL_ARGS } from '../product-packages.ts';
import { isAlive, killTree } from '../runs/tree.ts';

const PRODUCT = fileURLToPath(new URL('../../..', import.meta.url));

interface Pty { pid?: number; _agent?: { _getConsoleProcessList?: () => Promise<number[]>; inSocket?: { on(event: 'error', f: () => void): unknown } }; onData(f: (d: string) => void): void; onExit(f: (e?: { exitCode?: number }) => void): void; write(d: string): void; resize(c: number, r: number): void; kill(): void }
interface Screen {
  write(d: string, done?: () => void): void;
  resize(c: number, r: number): void;
  buffer: { active: { baseY: number; cursorX: number; cursorY: number; getLine(n: number): { translateToString(trim: boolean): string } | undefined } };
}
export interface ShellDeps {
  spawn(file: string, args: string[], options: object): Pty;
  Terminal: new (options: object) => Screen;
}

/** The two packages, or why they cannot be used. */
export async function loadShellDeps(): Promise<ShellDeps | string> {
  try {
    // Named through variables: a copy without the optional packages still loads and typechecks.
    const [ptyName, screenName] = ['node-pty', '@xterm/headless'];
    const pty = await import(ptyName!);
    const screen = await import(screenName!);
    return { spawn: (pty.default ?? pty).spawn, Terminal: (screen.default ?? screen).Terminal };
  } catch (err) {
    return (err as Error).message.split('\n')[0]!;
  }
}

async function npmInstall(out: (line: string) => void): Promise<void> {
  const npm = await which('npm');
  if (!npm) { out('npm was not found, so nothing was installed.'); return; }
  const inv = invocation(npm, [...INSTALL_ARGS]);
  await new Promise<void>((done) => {
    const child = run(inv.file, inv.args, { cwd: PRODUCT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const say = (d: Buffer) => { for (const line of d.toString().split('\n')) if (line.trim()) out(`  ${line.trimEnd()}`); };
    child.stdout.on('data', say);
    child.stderr.on('data', say);
    child.on('error', (err) => { out(err.message); done(); });
    child.on('close', () => done());
  });
}

/** The packages, installed first when they are missing. Null when they still cannot be used, after saying why. */
export async function ensureShellDeps(out: (line: string) => void, load = loadShellDeps, install = npmInstall): Promise<ShellDeps | null> {
  const had = await load();
  if (typeof had !== 'string') return had;
  out(`The shell tab needs node-pty and @xterm/headless. Installing them now: npm install, in ${PRODUCT}`);
  await install(out);
  const now = await load();
  if (typeof now !== 'string') { out('The shell tab is ready.'); return now; }
  out(`The shell tab cannot be used: ${now}`);
  out('If npm reported a blocked install script for node-pty, allow it in the product folder and run npm install again.');
  return null;
}

const released = new WeakSet<Pty>();
/**
 * Ends the program and gives back its terminal, once. On Windows a program that ended by itself still holds one, and that
 * keeps this process open. There node-pty also puts off kill() until the program's first output, so one that has printed
 * nothing is ended here. And five seconds after kill() it force-ends the program's number, without looking whose it is by
 * then: Windows gives numbers out again, so that can end somebody else's program. It is given no numbers to end.
 */
export function release(pty: Pty, ended: boolean): void {
  if (released.has(pty)) return;
  released.add(pty);
  const win = process.platform === 'win32';
  if (win && pty._agent) {
    pty._agent._getConsoleProcessList = () => Promise.resolve([]);
    // A key typed while the terminal closes has nowhere to go; node-pty has nobody listen for that, which ends this process.
    pty._agent.inSocket?.on('error', () => undefined);
  }
  if (!ended || win) pty.kill();
  if (!ended && win && pty.pid && isAlive(pty.pid)) killTree(pty.pid);
}

export class ShellPane {
  private readonly pty: Pty;
  private readonly screen: Screen;
  private size: [number, number];
  ended = false;

  constructor(deps: ShellDeps, cwd: string, cols: number, rows: number, changed: () => void, env: NodeJS.ProcessEnv = process.env) {
    const file = process.platform === 'win32' ? env.ComSpec ?? 'cmd.exe' : env.SHELL ?? '/bin/sh';
    this.size = [cols, rows];
    this.screen = new deps.Terminal({ cols, rows, allowProposedApi: true });
    this.pty = deps.spawn(file, [], { name: 'xterm-256color', cols, rows, cwd, env });
    this.pty.onData((d) => this.screen.write(d, changed));
    this.pty.onExit(() => { this.ended = true; changed(); });
  }

  write(data: string): void { if (!this.ended) this.pty.write(data); }

  resize(cols: number, rows: number): void {
    if (this.ended || (cols === this.size[0] && rows === this.size[1])) return;
    this.size = [cols, rows];
    this.pty.resize(cols, rows);
    this.screen.resize(cols, rows);
  }

  /** The visible lines, without colour, and where the cursor is (from 0). */
  view(): { lines: string[]; x: number; y: number } {
    const buffer = this.screen.buffer.active;
    const lines = Array.from({ length: this.size[1] }, (_, i) => buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? '');
    return { lines, x: buffer.cursorX, y: buffer.cursorY };
  }

  close(): void { release(this.pty, this.ended); this.ended = true; }
}
