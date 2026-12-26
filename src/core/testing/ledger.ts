/**
 * What each test file did when it last ran on this machine, so that a small edit after a long run repeats only the
 * files it reaches. A file's pass is kept with the exact state of the repository it passed on (a git tree) and is
 * reused while the changes since then do not reach it, its tools and environment are the same, and it is less than a
 * day old. A file that failed always runs. One that failed and passed on the same state is flaky, and runs until it
 * passes on another. Only suites whose command can be limited to files take part; CI reuses nothing.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { copyIndex } from '../git/git.ts';
import type { Suite, SuiteResult } from './tests.ts';

const MAX_AGE = 24 * 3600_000;
/** States a run compares with; each costs one diff and one selection. */
const STATES = 4;
/** Settings that end a run at the first failure: what did not run is then not told from what passed. */
const STOPS_EARLY = /\bbail\b|--maxfail|--exitfirst|(^|[\s"'])-x(?=[\s"']|$)|fail-?fast/im;
const CONFIGS = ['package.json', 'pyproject.toml', 'pytest.ini', 'setup.cfg', 'tox.ini', 'dart_test.yaml', ...['vitest', 'jest', 'vite'].flatMap((n) => ['js', 'ts', 'mjs', 'mts', 'cjs', 'cts', 'json'].map((e) => `${n}.config.${e}`))];

export interface FileEntry { ok: boolean; at: number; tree: string; tools: string; runs: number; failures: number; flakes: number; flaky?: boolean }

/** The git tree of every tracked and new file as it is now; empty where git cannot say. The index is not touched. */
export function treeOf(root: string): string {
  const run = (args: string[], env?: NodeJS.ProcessEnv) => spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...(env ? { env } : {}) });
  const at = run(['rev-parse', '--git-path', 'index']);
  if (at.status !== 0) return '';
  const scratch = mkdtempSync(join(tmpdir(), 'onecrew-index-'));
  try {
    const index = join(scratch, 'index');
    const now = resolve(root, at.stdout.trim());
    if (existsSync(now)) copyIndex(now, index);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    if (run(['add', '-A', ':/'], env).status !== 0) return '';
    const tree = run(['write-tree'], env);
    return tree.status === 0 ? tree.stdout.trim() : '';
  } catch { return ''; } finally { rmSync(scratch, { recursive: true, force: true }); }
}

/** The files that differ between two states, from `root`; null when an old one is gone. */
function between(root: string, old: string, now: string): string[] | null {
  if (old === now) return [];
  const r = spawnSync('git', ['diff', '--name-only', '--no-renames', '--relative', '-z', old, now], { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : null;
}

export interface LedgerOptions {
  file: string;
  /** What a suite's results depend on beside the files git knows. */
  tools: (s: Suite) => string;
  /** The test files, by path from the root, that changed files reach; null for all of them. */
  reached: (changed: string[]) => Set<string> | null;
}

export class Ledger {
  readonly tree: string;
  private readonly entries: Record<string, Record<string, FileEntry>>;
  private readonly reach = new Map<string, Set<string> | null>();
  private readonly root: string;
  private readonly o: LedgerOptions;

  constructor(root: string, o: LedgerOptions) {
    this.root = root;
    this.o = o;
    this.tree = treeOf(root);
    this.entries = readLedger(o.file);
  }

  private since(tree: string): Set<string> | null {
    if (!this.reach.has(tree)) {
      const changed = between(this.root, tree, this.tree);
      this.reach.set(tree, changed === null ? null : changed.length ? this.o.reached(changed) : new Set());
    }
    return this.reach.get(tree)!;
  }

  /** The files among `files` whose last pass still holds. `path` gives a file's path from the root. */
  holds(s: Suite, files: string[], path: (file: string) => string): Set<string> {
    const known = this.entries[s.id] ?? {};
    const states = new Map<string, string[]>();
    if (!this.tree) return new Set();
    const tools = this.o.tools(s);
    for (const f of files) {
      const e = known[f];
      if (e?.ok && !e.flaky && e.tools === tools && Date.now() - e.at < MAX_AGE) states.set(e.tree, [...(states.get(e.tree) ?? []), f]);
    }
    const newest = (t: string): number => Math.max(...states.get(t)!.map((f) => known[f]!.at));
    const held = new Set<string>();
    for (const tree of [...states.keys()].sort((a, b) => newest(b) - newest(a)).slice(0, STATES)) {
      const hit = this.since(tree);
      if (hit) for (const f of states.get(tree)!) if (!hit.has(path(f))) held.add(f);
    }
    return held;
  }

  /** The oldest pass among `files`. */
  oldest(s: Suite, files: Iterable<string>): number { return Math.min(...[...files].map((f) => this.entries[s.id]?.[f]?.at ?? 0)); }

  /** Up to `count` of `files`, those that waited longest for a run; one that passed on these very files has nothing to show. */
  waiting(s: Suite, files: string[], count: number): string[] {
    const known = this.entries[s.id] ?? {};
    const at = (f: string): number => known[f]?.at ?? 0;
    return files.filter((f) => !(known[f]?.ok && known[f].tree === this.tree)).sort((a, b) => at(a) - at(b) || a.localeCompare(b)).slice(0, count);
  }

  /** What failed last comes first: it says soonest whether it is fixed. */
  failedFirst(s: Suite, files: string[]): string[] {
    const failed = (f: string): number => (this.entries[s.id]?.[f]?.ok === false ? 0 : 1);
    return [...files].sort((a, b) => failed(a) - failed(b) || a.localeCompare(b));
  }

  /** Remember what ran, unless a file was saved meanwhile. `filesOf` names a whole suite's files. */
  record(results: SuiteResult[], filesOf: (s: Suite) => string[] | null): void {
    if (!this.tree || !results.some((r) => r.attempts.length) || treeOf(this.root) !== this.tree) return;
    for (const r of results) {
      const files = r.suite.files ?? filesOf(r.suite);
      if (!files?.length || !r.attempts.length) continue;
      const known = (this.entries[r.suite.id] ??= {});
      const tools = this.o.tools(r.suite);
      for (const a of r.attempts) {
        // A failed run counts only when its output names every file that failed, and it went on after the first.
        if (a.exitCode !== 0 && !a.files) continue;
        const failed = new Set(a.exitCode === 0 ? [] : a.files);
        const others = a.exitCode === 0 || !stopsEarly(r.suite);
        for (const f of new Set([...files, ...failed])) {
          const ok = !failed.has(f);
          if (ok && !others) continue;
          const e = known[f] ?? { ok, at: 0, tree: '', tools: '', runs: 0, failures: 0, flakes: 0 };
          const same = e.runs > 0 && e.tree === this.tree && e.tools === tools;
          const flipped = same && e.ok !== ok;
          const flaky = flipped || Boolean(e.flaky && (same || !ok));
          known[f] = { ok, at: Date.now(), tree: this.tree, tools, runs: e.runs + 1, failures: e.failures + (ok ? 0 : 1), flakes: e.flakes + (flipped ? 1 : 0), ...(flaky ? { flaky } : {}) };
        }
      }
    }
    try {
      mkdirSync(dirname(this.o.file), { recursive: true });
      const next = `${this.o.file}.${process.pid}`;
      writeFileSync(next, JSON.stringify(this.entries));
      renameSync(next, this.o.file);
    } catch { /* a result that cannot be kept is run again */ }
  }
}

export function readLedger(file: string): Record<string, Record<string, FileEntry>> {
  try { return JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, FileEntry>>; } catch { return {}; }
}

function stopsEarly(s: Suite): boolean {
  return STOPS_EARLY.test(s.command) || CONFIGS.some((f) => { try { return STOPS_EARLY.test(readFileSync(join(s.dir, f), 'utf8')); } catch { return false; } });
}
