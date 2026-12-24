/**
 * Which test files a change can reach. JavaScript and TypeScript follow the import graph backwards from each changed
 * file; Go goes by package and Python by the test file's name. Any doubt means everything runs: shared test set-up
 * changed, a large part of the repository changed, or no test reaches a changed file.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, extname, join, posix, relative } from 'node:path';

const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/.*\.[cm]?[jt]sx?$|\.(test|spec)\.[cm]?[jt]sx?$|_test\.go$|(^|\/)test_[^/]*\.py$|_test\.py$/;
/** Test configuration and helpers: a change to one of these can affect any test. */
const SETUP = /(^|\/)(jest\.config\.[^/]+|vitest\.config\.[^/]+|vite\.config\.[^/]+|babel\.config\.[^/]+|\.babelrc|pytest\.ini|setup\.cfg|conftest\.py|tox\.ini|go\.mod|go\.sum|Makefile|\.nvmrc|\.node-version|\.env[^/]*)$|(^|\/)(test|tests)\/(helpers?|fixtures?|setup|support)[^/]*($|\/)/;
const CODE = /\.[cm]?[jt]sx?$|\.py$|\.go$/;
/** Files no test reads: a change to one runs nothing. Any other file that is not code could be test data. */
const INERT = /\.(md|mdx|txt|rst|png|jpe?g|gif|svg|ico|webp|woff2?)$/i;
const SCRIPT = /\.[cm]?[jt]sx?$/;

export interface Affected {
  mode: 'selected' | 'all';
  /** The test files the change reaches, by repository path; every test file when `mode` is `all`. */
  tests: string[];
  reasons: string[];
}

const IMPORT = /(?:import|export)\s[^'"`]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\s*\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s+['"]([^'"]+)['"]/gm;

/** Relative imports of a file, resolved to repository paths. */
function importsOf(root: string, file: string, all: ReadonlySet<string>): string[] {
  let text: string;
  try { text = readFileSync(join(root, file), 'utf8'); } catch { return []; }
  const found: string[] = [];
  for (const m of text.matchAll(IMPORT)) {
    const spec = m[1] ?? m[2] ?? m[3] ?? m[4];
    if (!spec?.startsWith('.')) continue;
    const base = posix.normalize(posix.join(posix.dirname(file), spec));
    const stem = base.replace(/\.(js|mjs|cjs)$/, '');
    const hit = [base, ...['.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '.mts'].map((x) => stem + x), `${base}/index.ts`, `${base}/index.tsx`, `${base}/index.js`].find((c) => all.has(c));
    if (hit) found.push(hit);
  }
  return found;
}

export function affectedTests(root: string, changed: string[]): Affected {
  const listed = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  const files = listed.status === 0 ? listed.stdout.split('\0').filter(Boolean) : [];
  const tests = files.filter((f) => TEST_FILE.test(f));
  const everything = (reason: string): Affected => ({ mode: 'all', tests, reasons: [reason] });
  if (!files.length) return everything('not a git repository, so what a change reaches is unknown');
  const setup = changed.filter((f) => SETUP.test(f));
  if (setup.length) return everything(`test set-up changed: ${setup.slice(0, 5).join(', ')}`);
  if (files.length > 20 && changed.length > files.length * 0.4) return everything(`${changed.length} of ${files.length} files changed`);

  const all = new Set(files);
  const importers = new Map<string, string[]>();
  for (const f of files) if (SCRIPT.test(f)) for (const dep of importsOf(root, f, all)) importers.set(dep, [...(importers.get(dep) ?? []), f]);
  const picked = new Set<string>();
  const reasons: string[] = [];
  const unreached: string[] = [];
  for (const f of changed) {
    if (!all.has(f) || INERT.test(f)) continue;
    if (!CODE.test(f)) { unreached.push(f); continue; }
    if (TEST_FILE.test(f)) { picked.add(f); reasons.push(`${f}: the test itself changed`); continue; }
    const hits = new Set<string>();
    const seen = new Set<string>([f]);
    for (const cur of seen) {
      for (const imp of importers.get(cur) ?? []) {
        if (TEST_FILE.test(imp)) hits.add(imp);
        else seen.add(imp);
      }
    }
    const stem = basename(f, extname(f));
    for (const t of tests) {
      const name = basename(t);
      if (name.startsWith(`${stem}.test.`) || name.startsWith(`${stem}.spec.`) || name === `test_${stem}.py` || name === `${stem}_test.py`) hits.add(t);
      if (f.endsWith('.go') && t.endsWith('_test.go') && dirname(t) === dirname(f)) hits.add(t);
    }
    if (!hits.size) unreached.push(f);
    else reasons.push(`${f}: ${hits.size} test file(s) reach it`);
    for (const h of hits) picked.add(h);
  }
  if (unreached.length) return everything(`no test reaches ${unreached.slice(0, 5).join(', ')}${unreached.length > 5 ? ` and ${unreached.length - 5} more` : ''}, so every test runs`);
  return { mode: 'selected', tests: [...picked].sort(), reasons: reasons.length ? reasons : ['no code changed'] };
}

const quote = (files: string[]): string => files.map((f) => JSON.stringify(f)).join(' ');

/**
 * The suite's command limited to `files` (paths from the suite's folder), or null when that cannot be done without
 * guessing: only a single plain command of a runner that takes test files as arguments is changed.
 */
export function narrowCommand(s: { command: string; runner: string; body: string }, files: string[]): string | null {
  const body = s.body.trim();
  if (/[|&;<>`$(){}…\n]/.test(body)) return null;
  if (s.runner === 'node:test') {
    const words: string[] = body.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    if (words[0] !== 'node' || !words.includes('--test')) return null;
    // Everything that is not an option names test files or globs; an option's value uses `=`.
    if (words.slice(1).some((w, i) => !w.startsWith('-') && /^--(import|require|loader|test-reporter|test-reporter-destination|test-concurrency|test-timeout|env-file)$|^-r$/.test(words[i] ?? ''))) return null;
    return [...words.filter((w, i) => i === 0 || w.startsWith('-')), quote(files)].join(' ');
  }
  if ((s.runner === 'vitest' || s.runner === 'jest') && /^(npx\s+)?(vitest(\s+run)?|jest)(\s+-\S+)*$/.test(body)) return `${s.command}${/^npm /.test(s.command) ? ' --' : ''} ${quote(files)}`;
  if (s.runner === 'pytest' && /^((python3?|py|uv run|poetry run)\s+)?(-m\s+)?pytest(\s+-\S+)*$/.test(s.command)) return `${s.command} ${quote(files)}`;
  if (s.runner === 'go' && /^go test(\s+-\S+)*\s+\.\/\.\.\.$/.test(s.command)) return s.command.replace('./...', [...new Set(files.map((f) => `./${dirname(f)}`))].join(' '));
  return null;
}

/** The test files under `dir`, as paths from it. */
export const under = (root: string, dir: string, tests: string[]): string[] => {
  const rel = relative(root, dir).replace(/\\/g, '/');
  return tests.filter((t) => !rel || t.startsWith(`${rel}/`)).map((t) => (rel ? t.slice(rel.length + 1) : t));
};

/** The names of the test cases that failed, from TAP, node, pytest, go, Jest and Vitest output. */
export function failedCases(output: string): string[] {
  const names = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s*not ok \d+ - (.+?)(?:\s+#.*)?$/.exec(line) ?? /^\s*[✖✕×]\s+(.+?)(?:\s+\([\d.]+ ?m?s\))?$/.exec(line) ?? /^FAILED (\S+::\S+)/.exec(line) ?? /^(\S+::\S+)\s+FAILED/.exec(line) ?? /^\s*--- FAIL: (\S+)/.exec(line);
    if (m && !/^failing tests:$/.test(m[1]!)) names.add(m[1]!.trim());
  }
  return [...names].slice(0, 200);
}

// ---- coverage floor -----------------------------------------------------------------------------------------------

export interface Coverage { lines: number; statements?: number; branches?: number; functions?: number }

const pct = (hit: number, found: number): number => Math.round((hit / found) * 10_000) / 100;

/** The coverage report of the last run: Istanbul's json-summary, or lcov. */
export function readCoverage(root: string, file?: string): { coverage: Coverage; from: string } | null {
  for (const from of file ? [file] : ['coverage/coverage-summary.json', 'coverage/lcov.info', 'lcov.info', 'coverage.lcov']) {
    const path = join(root, from);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, 'utf8');
    if (from.endsWith('.json')) {
      const t = (JSON.parse(text) as { total?: Partial<Record<keyof Coverage, { pct: number }>> }).total;
      if (t?.lines) return { from, coverage: Object.fromEntries((['lines', 'statements', 'branches', 'functions'] as const).filter((k) => t[k]).map((k) => [k, t[k]!.pct])) as unknown as Coverage };
      continue;
    }
    const sum: Record<string, number> = {};
    for (const line of text.split('\n')) { const [k, v] = line.split(':'); if (k && /^(LF|LH|BRF|BRH|FNF|FNH)$/.test(k)) sum[k] = (sum[k] ?? 0) + Number(v); }
    if (sum.LF) return { from, coverage: { lines: pct(sum.LH ?? 0, sum.LF), ...(sum.BRF ? { branches: pct(sum.BRH ?? 0, sum.BRF) } : {}), ...(sum.FNF ? { functions: pct(sum.FNH ?? 0, sum.FNF) } : {}) } };
  }
  return null;
}

/** Compare coverage with the recorded floor. `floor` is what to store: it only rises, unless `accept` says otherwise. */
export function coverageFloor(now: Coverage, floor: Coverage | null, o: { tolerance?: number; accept?: boolean } = {}): { drops: { kind: keyof Coverage; now: number; floor: number }[]; floor: Coverage } {
  const kinds = Object.keys(now) as (keyof Coverage)[];
  const drops = o.accept || !floor ? [] : kinds.filter((k) => floor[k] !== undefined && now[k]! + (o.tolerance ?? 0.1) < floor[k]!).map((k) => ({ kind: k, now: now[k]!, floor: floor[k]! }));
  return { drops, floor: o.accept || !floor ? now : { ...floor, ...(Object.fromEntries(kinds.map((k) => [k, Math.max(now[k]!, floor[k] ?? 0)])) as Partial<Coverage>) } };
}
