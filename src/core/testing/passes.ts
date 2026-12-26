/**
 * Checks that already passed on exactly these inputs, kept on this machine so they are not run again. A pass is
 * remembered by its command, the versions of the tools it starts, what is installed, the environment its files name
 * and the content of every file its project can read. It is shown as reused with its time, never as a new run. A check
 * that ever failed on the same inputs is flaky there and always runs. CI reuses nothing.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { dataHome, workspacePaths } from '../paths.ts';
import { git } from '../standards/git.ts';

/** Some tests read the clock, so a pass is believed for a day. */
const MAX_AGE = 24 * 3600_000;
const KEEP = 400;
/** Folders git ignores that hold copies of what the lockfiles name, or what a check leaves behind. */
const CACHES = /(^|\/)(node_modules|\.venv|venv|__pycache__|\.[\w-]*cache|coverage|\.dart_tool|\.gradle|\.angular|\.turbo|\.nx|\.next|\.svelte-kit|target|test-results|playwright-report)\/$/;
const TOOLS = ['node', 'npm', 'pnpm', 'yarn', 'bun', 'deno', 'python', 'python3', 'uv', 'poetry', 'pytest', 'go', 'cargo', 'dotnet', 'java', 'mvn', 'gradle', 'flutter', 'dart', 'ruby', 'php', 'swift', 'elixir'];
/** A script that walks folders and climbs out of its own can read any project. */
const ROAMS = /\breaddir(Sync)?\(|\bglob(Sync)?\(|\.r?glob\(|\bos\.walk\(|\bls-files\b|\blistSync\(/;

export interface PassOptions {
  /** The folders of the projects, from the root; '' is the root itself. */
  dirs: string[];
  /** Folders of records no check reads, such as the work map. */
  skip?: string[];
  env?: NodeJS.ProcessEnv;
  /** Where passes are kept. */
  file?: string;
}

const off = (env: NodeJS.ProcessEnv): boolean => /^(1|true)$/i.test(env.CI ?? '') || Boolean(env.GITHUB_ACTIONS) || /^off$/i.test(env.ONECREW_CHECK_CACHE ?? '');
const sha = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');

const versions = new Map<string, string>();
function version(tool: string, env: NodeJS.ProcessEnv): string {
  const key = `${tool}\0${env.PATH ?? env.Path ?? ''}`;
  let v = versions.get(key);
  if (v === undefined) {
    const ask = tool === 'go' ? 'version' : '--version', how = { encoding: 'utf8', timeout: 20_000, windowsHide: true, env } as const;
    // npm and its like are .cmd files on Windows, which only a shell starts; it is given one fixed line, never arguments.
    const r = process.platform === 'win32' ? spawnSync(`${tool} ${ask}`, { ...how, shell: true }) : spawnSync(tool, [ask], how);
    versions.set(key, v = r.status === 0 ? `${tool} ${r.stdout.trim()}` : `${tool} missing`);
  }
  return v;
}

export class Passes {
  private readonly env: NodeJS.ProcessEnv;
  private readonly file: string | null;
  private readonly dirs: string[];
  private content: Map<string, string> | null = null;
  private readonly inputs = new Map<string, string | null>();
  private readonly surroundings = new Map<string, string>();
  private readonly ignored = new Set<string>();

  private readonly root: string;
  private readonly o: PassOptions;

  constructor(root: string, o: PassOptions) {
    this.root = root;
    this.o = o;
    this.env = o.env ?? process.env;
    this.file = off(this.env) ? null : o.file ?? join(workspacePaths(root, dataHome()).dir, 'passes.json');
    this.dirs = [...new Set(o.dirs)].filter(Boolean).sort((a, b) => b.length - a.length);
  }

  /** What a pass of `command` in `dir` is remembered by; null when nothing may be reused here. */
  key(command: string, dir = ''): string | null {
    if (!this.file) return null;
    if (!this.inputs.has(dir)) this.inputs.set(dir, this.read(dir));
    const inputs = this.inputs.get(dir);
    if (!inputs) return null;
    return sha(JSON.stringify([command, dir, process.platform, process.version, this.toolsOf(command, dir), inputs]));
  }

  private toolsOf(command: string, dir: string): string[] {
    const manifest = join(this.root, dir, 'package.json');
    const said = `${command} ${existsSync(manifest) ? readFileSync(manifest, 'utf8') : ''}`;
    return TOOLS.filter((t) => new RegExp(`(^|[\\s"'/;&|])${t}(?=[\\s"';&|]|$)`).test(said)).map((t) => version(t, this.env));
  }

  /** Whether anything may be reused here. */
  get on(): boolean { return this.file !== null; }

  /** What a result of `command` in `dir` depends on beside the files git keeps: tools, packages, environment and ignored files. */
  around(command: string, dir = ''): string | null {
    if (this.key(command, dir) === null) return null;
    return sha(JSON.stringify([process.platform, process.version, this.toolsOf(command, dir), this.surroundings.get(dir)]));
  }

  /** When these inputs passed, or null when they did not, did so too long ago, or ever failed. */
  passedAt(key: string | null): number | null {
    const at = key ? this.load()[key]?.at : undefined;
    return at && Date.now() - at < MAX_AGE ? at : null;
  }

  /**
   * What to remember a pass by, when `before` is the state it started from: the state now, as long as only ignored
   * folders changed, which are what the run itself wrote. Null when a file was saved meanwhile: it belongs to neither.
   */
  keyAfter(before: Passes, command: string, dir = ''): string | null {
    const read = (p: Passes): string => JSON.stringify([...p.files()].filter(([f]) => !f.endsWith('/')).sort());
    const was = before.key(command, dir);
    const now = this.key(command, dir);
    return was && (now === was || read(before) === read(this)) ? now : null;
  }

  /** Remember a result. One that needed a second try counts as a failure. */
  record(key: string | null, ok: boolean): void {
    if (!key || !this.file) return;
    const all = this.load();
    all[key] = ok && !all[key]?.failed ? { at: Date.now() } : { failed: Date.now() };
    const kept = Object.entries(all).sort(([, a], [, b]) => (b.at ?? b.failed ?? 0) - (a.at ?? a.failed ?? 0)).slice(0, KEEP);
    try { mkdirSync(dirname(this.file), { recursive: true }); writeFileSync(this.file, JSON.stringify(Object.fromEntries(kept))); } catch { /* a pass that cannot be kept is run again */ }
  }

  private load(): Record<string, { at?: number; failed?: number }> {
    try { return JSON.parse(readFileSync(this.file!, 'utf8')) as Record<string, { at?: number; failed?: number }>; } catch { return {}; }
  }

  private owner(file: string): string { return this.dirs.find((d) => file.startsWith(`${d}/`)) ?? ''; }

  /** Every file and the hash of what it holds now; empty where git cannot say. */
  private files(): Map<string, string> {
    if (this.content) return this.content;
    const list = (...args: string[]): string[] => git(this.root, args).split('\0').filter(Boolean);
    const found = new Map<string, string>();
    for (const line of list('ls-files', '-s', '-z')) { const [meta, path] = line.split('\t'); if (path) found.set(path, meta!); }
    for (const path of new Set([...list('diff', '--name-only', '--no-renames', '--relative', '-z'), ...list('ls-files', '--others', '--exclude-standard', '-z')])) this.hash(path, found);
    // What git ignores can still be read: a local setting, a generated module, a built package.
    for (const path of list('ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z')) {
      this.ignored.add(path);
      if (!path.endsWith('/')) this.hash(path, found);
      else if (!CACHES.test(path)) found.set(path, this.listing(join(this.root, path)));
    }
    for (const path of [...found.keys()]) if (this.o.skip?.some((s) => s && path.startsWith(`${s}/`))) found.delete(path);
    return this.content = found;
  }

  private hash(path: string, into: Map<string, string>): void {
    try { into.set(path, sha(readFileSync(join(this.root, path)))); } catch { into.delete(path); }
  }

  /** The names, sizes and times below an ignored folder; one too large to read gives a value that never repeats. */
  private listing(dir: string): string {
    const out: string[] = [];
    const walk = (at: string): void => {
      for (const e of readdirSync(at, { withFileTypes: true })) {
        if (out.length > 20_000) return;
        const p = join(at, e.name);
        if (e.isDirectory()) { if (!CACHES.test(`${e.name}/`)) walk(p); } else { const s = statSync(p, { throwIfNoEntry: false }); out.push(`${p}:${s?.size}:${s?.mtimeMs}`); }
      }
    };
    try { walk(dir); } catch { return `unreadable ${Date.now()}`; }
    return out.length > 20_000 ? `too large ${Date.now()}` : sha(out.sort().join('\n'));
  }

  private names(dir: string): string[] {
    const own = [dir, `../${basename(dir)}`];
    for (const [file, re] of [['package.json', /"name"\s*:\s*"([^"]+)"/], ['pyproject.toml', /^name\s*=\s*["']([^"']+)/m], ['pubspec.yaml', /^name:\s*(\S+)/m], ['go.mod', /^module\s+(\S+)/m], ['Cargo.toml', /^name\s*=\s*"([^"]+)/m]] as const) {
      try { const m = re.exec(readFileSync(join(this.root, dir, file), 'utf8')); if (m) own.push(m[1]!); } catch { /* not that kind of project */ }
    }
    return own;
  }

  /** The digest of what `dir` can read: its own files, those of no project, and each project they name, and so on. */
  private read(dir: string): string | null {
    const files = this.files();
    if (!files.size) return null;
    const by = new Map<string, string[]>();
    for (const f of files.keys()) { const d = this.owner(f); by.set(d, [...(by.get(d) ?? []), f]); }
    const texts = new Map<string, string>();
    const text = (d: string): string => {
      if (!texts.has(d)) texts.set(d, (by.get(d) ?? []).map((f) => { try { const p = join(this.root, f); return f.endsWith('/') || /lock/i.test(f) || statSync(p).size > 1_000_000 ? '' : readFileSync(p, 'utf8'); } catch { return ''; } }).join('\n'));
      return texts.get(d)!;
    };
    // The root's command may hand the work to every project. The root's files are read by each project; what they name is not.
    const reads = new Set(['', dir, ...(dir === '' ? this.dirs : [])]);
    for (const d of reads) {
      if (d === '') continue;
      if (ROAMS.test(text(d)) && /\.\.\/\.\.|['"]\.\.['"]\s*,\s*['"]\.\.['"]|parents\[/.test(text(d))) for (const x of this.dirs) reads.add(x);
      for (const other of this.dirs) if (!reads.has(other) && this.names(other).some((n) => text(d).includes(n))) reads.add(other);
    }
    const words = new Set([...reads].flatMap((d) => text(d).match(/\b[A-Z][A-Z0-9_]{2,}\b/g) ?? []));
    const env = Object.keys(this.env).filter((k) => k === 'NODE_OPTIONS' || (words.has(k) && !/^(PATH|PWD|OLDPWD|TERM|SHLVL|HOME|USER|SHELL|LANG|TMPDIR|TEMP|TMP)$/.test(k))).sort().map((k) => [k, this.env[k]]);
    const installed = [...reads].map((d) => {
      const at = join(this.root, d);
      const packages = join(at, 'node_modules', '.package-lock.json');
      const venv = join(at, '.venv', 'lib');
      return [existsSync(packages) ? sha(readFileSync(packages)) : '', existsSync(venv) ? readdirSync(venv).flatMap((v) => { try { return readdirSync(join(venv, v, 'site-packages')); } catch { return []; } }).sort().join() : ''];
    });
    this.surroundings.set(dir, sha(JSON.stringify([[...reads].sort().flatMap((d) => (by.get(d) ?? []).filter((f) => this.ignored.has(f)).sort().map((f) => [f, files.get(f)])), env, installed])));
    return sha(JSON.stringify([[...reads].sort().flatMap((d) => (by.get(d) ?? []).sort().map((f) => [f, files.get(f)])), env, installed]));
  }
}

/** How many projects' checks run at once when the repository does not say. */
export const defaultJobs = (): number => Math.min(4, Math.max(1, Math.floor(cpus().length / 2)));

/** Runs `work` on each item, up to `jobs` at a time; items of one folder keep their order and never overlap. Results come in the order given. With `weight`,
 * the longest folder starts first, so that none is left to finish alone. */
export async function together<T, R>(items: T[], folder: (item: T) => string, jobs: number, work: (item: T) => Promise<R>, weight?: (item: T) => number): Promise<R[]> {
  const out = new Array<R>(items.length);
  const lanes = new Map<string, number[]>();
  items.forEach((item, i) => { const f = folder(item); lanes.set(f, [...(lanes.get(f) ?? []), i]); });
  const waiting = [...lanes.values()];
  if (weight) { const of = (lane: number[]): number => lane.reduce((a, i) => a + weight(items[i]!), 0); waiting.sort((a, b) => of(b) - of(a)); }
  const next = async (): Promise<void> => {
    for (let lane = waiting.shift(); lane; lane = waiting.shift()) for (const i of lane) out[i] = await work(items[i]!);
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, jobs), waiting.length) }, next));
  return out;
}
