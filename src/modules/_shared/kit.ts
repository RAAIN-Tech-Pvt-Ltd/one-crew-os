/**
 * What the modules share: arguments, git, files, tables and running commands. A paid module can import it too: its
 * build inlines this file, so it may import only Node built-ins, with named imports (`import { a } from 'node:x'`).
 */
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

export interface Ctx {
  id: string;
  dir: string;
  engineVersion: string;
  hasEntitlement(e: string): boolean;
  licenseToken(): string | null;
  addCommand(c: { name: string; summary: string; run(args: string[]): Promise<number> | number }): void;
  addRpc(name: string, h: (p: unknown) => unknown): void;
  platform?: (method: 'GET' | 'PUT' | 'POST' | 'DELETE', path: string, body?: unknown) => Promise<{ status: number; json: unknown }>;
}

export type Out = (t: string) => void;
export const out: Out = (t) => process.stdout.write(t + '\n');
export const err: Out = (t) => process.stderr.write(t + '\n');

export class UsageError extends Error {}

/** Register a command whose errors become exit codes: 2 for wrong usage, 1 for a failure. */
export function command(ctx: Ctx, name: string, summary: string, run: (args: string[]) => Promise<number> | number): void {
  ctx.addCommand({
    name,
    summary,
    run: async (args) => {
      try {
        return await run(args);
      } catch (e) {
        const said = (e as Error).message;
        // What was wrong with one value is a sentence, not the shape of the command.
        const shape = !(e instanceof UsageError) ? '' : said === name || said.startsWith(`${name} `) ? said : /^[<[]/.test(said) ? `${name} ${said}` : '';
        err(shape ? `usage: onecrew ${ctx.id} ${shape}` : `onecrew ${ctx.id} ${name}: ${said}`);
        return e instanceof UsageError ? 2 : 1;
      }
    },
  });
}

export interface Parsed {
  pos: string[];
  str(name: string): string | undefined;
  num(name: string): number | undefined;
  list(name: string): string[];
  has(name: string): boolean;
}

/** Long options only. `bools` take no value; every other option takes one and may repeat. */
export function args(argv: string[], bools: string[] = [], values: string[] = []): Parsed {
  const options: Record<string, { type: 'boolean' | 'string'; multiple?: boolean }> = { json: { type: 'boolean' } };
  for (const b of bools) options[b] = { type: 'boolean' };
  for (const v of values) options[v] = { type: 'string', multiple: true };
  let r;
  try {
    r = parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch (e) {
    throw new UsageError((e as Error).message.split('. To specify')[0]!);
  }
  const v = r.values as Record<string, unknown>;
  const last = (n: string) => {
    const x = v[n];
    return Array.isArray(x) ? (x.at(-1) as string | undefined) : undefined;
  };
  return {
    pos: r.positionals,
    str: last,
    num: (n) => {
      const s = last(n);
      if (s === undefined) return undefined;
      const x = Number(s);
      if (!Number.isFinite(x)) throw new UsageError(`--${n} must be a number`);
      return x;
    },
    list: (n) => ((v[n] as string[] | undefined) ?? []).flatMap((s) => s.split(',')).map((s) => s.trim()).filter(Boolean),
    has: (n) => v[n] === true,
  };
}

export function git(cwd: string, argv: string[], opts: { allowFail?: boolean; input?: string } = {}): string {
  const r = spawnSync('git', argv, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...(opts.input !== undefined ? { input: opts.input } : {}) });
  if (r.status !== 0 && !opts.allowFail) throw new Error(`git ${argv.join(' ')} failed: ${(r.stderr || r.stdout || '').trim().slice(0, 300)}`);
  return r.status === 0 ? r.stdout : '';
}

/** The repository root containing `cwd`, or `cwd` itself outside a repository. */
export function repoRoot(cwd = process.cwd()): string {
  return git(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true }).trim() || resolve(cwd);
}

export function isRepo(cwd: string): boolean {
  return git(cwd, ['rev-parse', '--is-inside-work-tree'], { allowFail: true }).trim() === 'true';
}

/** The folder of the repository's work map: the one its settings name, else the engine's default. */
export function workDir(root: string): string {
  return readJson<{ workDir?: string }>(join(root, '.onecrew', 'standards.json'), {}).workDir ?? '.todo';
}

/** Repository-scoped state lives in `<repo>/.onecrew/<module>/`, next to the standards kit's own files. */
export function stateDir(root: string, module: string): string {
  return join(root, '.onecrew', module);
}

/** onecrew's data folder, computed the way the engine computes it. */
export function dataHome(env: NodeJS.ProcessEnv = process.env): string {
  if (env.ONECREW_HOME) return resolve(env.ONECREW_HOME);
  if (process.platform === 'win32') return join(env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'onecrew');
  return join(env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'onecrew');
}

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

/** Atomic write: a crash never leaves half a file. */
export function writeJson(file: string, value: unknown): void {
  writeText(file, JSON.stringify(value, null, 2) + '\n');
}

export function writeText(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Run a shell command line in `cwd`; output is captured, never shown unless asked. */
export function sh(cwd: string, line: string, timeoutMs = 30 * 60_000): { code: number; output: string; ms: number } {
  const start = Date.now();
  const win = process.platform === 'win32';
  const shell = win ? { cmd: 'cmd.exe', a: ['/d', '/s', '/c', `"${line}"`] } : { cmd: '/bin/sh', a: ['-c', line] };
  const r = spawnSync(shell.cmd, shell.a, { windowsVerbatimArguments: win, cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env: process.env });
  return { code: r.status ?? (r.signal ? 128 : 1), output: `${r.stdout ?? ''}${r.stderr ?? ''}`, ms: Date.now() - start };
}

/** How to run onecrew itself: ONECREW_CLI (a onecrew entry script) when set, else this process's own entry, else `onecrew` on PATH. */
export function onecrewArgv(): { cmd: string; pre: string[] } {
  const entry = process.env.ONECREW_CLI || process.argv[1];
  return entry && existsSync(entry) ? { cmd: process.execPath, pre: [entry] } : { cmd: 'onecrew', pre: [] };
}

export function onecrewJson<T>(cwd: string, argv: string[]): T | null {
  const c = onecrewArgv();
  try {
    return JSON.parse(execFileSync(c.cmd, [...c.pre, ...argv, '--json'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 })) as T;
  } catch {
    return null;
  }
}

export function table(rows: string[][]): string {
  const w = rows[0]?.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length))) ?? [];
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(w[i]!))).join('  ')).join('\n');
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function today(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}
