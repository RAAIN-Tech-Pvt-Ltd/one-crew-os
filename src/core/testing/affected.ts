/**
 * Which test files a change can reach, by following what uses each changed file (graph.ts); Go goes by package. Any
 * doubt runs everything in that project: shared test set-up changed, a file was deleted, a path the repository marks as
 * sensitive changed, or no test reaches a changed file.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative } from 'node:path';
import { globToRegExp } from '../standards/checks.ts';
import { buildGraph, reachedFrom, type Graph } from './graph.ts';

const NAMED_TEST = /\.(test|spec)\.[cm]?[jt]sx?$|_test\.(go|dart|py)$|(^|\/)test_[^/]*\.py$/;
/** A script in a test folder is a test only in a repository that names none of its tests. */
const IN_TEST_FOLDER = /(^|\/)(tests?|__tests__|spec)\/.*\.[cm]?[jt]sx?$/;
/** Test configuration and set-up: a change to one of these can affect any test. */
const CONFIG = /(^|\/)(jest\.config\.[^/]+|vitest\.config\.[^/]+|vite\.config\.[^/]+|babel\.config\.[^/]+|angular\.json|\.babelrc|pytest\.ini|setup\.cfg|conftest\.py|flutter_test_config\.dart|dart_test\.yaml|tox\.ini|go\.mod|go\.sum|Makefile|\.nvmrc|\.node-version|\.env[^/]*)$/;
const CODE = /\.[cm]?[jt]sx?$|\.py$|\.go$|\.dart$/;
/** Files no test reads, and type declarations, which do nothing when run: a change to one runs no test. Any other file that is not code could be test data. */
const INERT = /\.(md|mdx|txt|rst|png|jpe?g|gif|svg|ico|webp|woff2?|d\.[cm]?ts)$/i;
/** What onecrew writes at the root as work goes on, such as a claim or a note: never an input of the repository's own tests. */
const WORK_MAP = /^\.work\/(queue\.json|handoff\.json|journal\.jsonl|items\/)/;
/** A test that lists or walks files reads code it never imports. */
const SCANS = /\breaddir(Sync)?\(|\bglob(Sync)?\(|\.r?glob\(|\bos\.walk\(|\bls-files\b|\blistSync\(|import\.meta\.glob/;
/** What such a test needs to reach the repository, and not a folder it made: its own place, or a path from where it runs. */
const ANCHORED = /import\.meta\.(url|dirname|filename|glob)|\b__(dirname|file)\b|process\.cwd\(\)|\bgetcwd\(|Directory\.current|\b(REPO_)?ROOT\b|\b(repo|project)_?[Rr]oot\b|\bls-files\b|\b(readdir(Sync)?|r?glob(Sync)?|walk|Path|Directory)\(\s*[fr]?['"]/;
/** A listing kept to some extensions: `*.yaml`, `endsWith('.ts')`, `/\.ts$/`. */
const LISTED = /\*\.\w|ends[wW]ith\(\s*['"]\.\w|\bsuffix\b|\bextname\(|\\\.\(?\??:?\w+[^/\n]{0,40}\$/;

/** Whether a test that lists files could read `file`: it names the extension or, naming none, a folder the file is in or no folder at all. */
function couldList(text: string, file: string, tops: string[]): boolean {
  if (!SCANS.test(text) || !ANCHORED.test(text)) return false;
  const word = (w: string): boolean => new RegExp(`(^|[^\\w-])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w-])`).test(text);
  const ext = extname(file);
  if (LISTED.test(text)) return !ext || new RegExp(`\\b${ext.slice(1).replace(/\W/g, '')}\\b|\\b${ext.slice(1, 3)}\\??[a-z]?\\b`).test(text);
  return dirname(file).split('/').some(word) || !tops.some(word);
}

/** Paths whose change runs a project's whole suite unless `tests.escalate` names others: a miss there costs the most. */
export const ESCALATE = ['**/migrations/**', '**/auth/**', '**/authentication/**', '**/authorization/**', '**/permissions/**'];

export interface Affected {
  mode: 'selected' | 'all';
  /** The test files the change reaches, by repository path; every test file when `mode` is `all`. */
  tests: string[];
  reasons: string[];
  /** The changed files that need their project's whole suite; null when it is unknown what the change reaches at all. */
  whole: string[] | null;
  /** The test files picked beside `whole`. */
  picked: string[];
}

export interface AffectedOptions {
  /** The projects' folders, so a file one project cannot place leaves the others' selection alone. */
  dirs?: string[];
  escalate?: string[];
  /** Paths no test covers on purpose: a change there is named, and does not run everything. */
  untested?: string[];
  /** Follow this many links between files only, further where no test is that near. */
  steps?: number;
}

function testFiles(files: string[]): string[] {
  const named = files.some((f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f));
  return files.filter((f) => NAMED_TEST.test(f) || (!named && IN_TEST_FOLDER.test(f)));
}

/** The files whose text names the closest folder above `file` that any source names, as `a/b` or `'a', 'b'`. */
function naming(g: Graph, file: string, flat: Map<string, string>): string[] {
  if (!flat.size) for (const f of g.files) if (CODE.test(f)) flat.set(f, g.text(f).replace(/(['"`])\s*,\s*['"`]/g, '/'));
  for (let dir = dirname(file); dir.includes('/'); dir = dirname(dir)) {
    const hits = [...flat].filter(([, t]) => t.includes(dir)).map(([f]) => f);
    if (hits.length) return hits;
  }
  return [];
}

function repositoryFiles(root: string): string[] {
  const listed = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  return listed.status === 0 ? [...new Set(listed.stdout.split('\0').filter((f) => f && existsSync(join(root, f))))] : [];
}

/** Every test file of the repository, by path from its root. */
export const allTestFiles = (root: string): string[] => testFiles(repositoryFiles(root));

export function affectedTests(root: string, changed: string[], o: AffectedOptions = {}): Affected {
  const files = repositoryFiles(root);
  const tests = testFiles(files);
  const unknown = (reason: string): Affected => ({ mode: 'all', tests, reasons: [reason], whole: null, picked: [] });
  if (!files.length) return unknown('not a git repository, so what a change reaches is unknown');
  if (files.length > 20 && changed.length > files.length * 0.4) return unknown(`${changed.length} of ${files.length} files changed`);
  const matter = changed.filter((f) => !INERT.test(f) && !WORK_MAP.test(f));
  if (!matter.length) return { mode: 'selected', tests: [], reasons: ['no code changed'], whole: [], picked: [] };

  const g = buildGraph(root, files);
  const isTest = new Set(tests);
  const escalate = (o.escalate ?? ESCALATE).map((glob) => ({ glob, re: globToRegExp(glob) }));
  const picked = new Set<string>();
  const reasons: string[] = [];
  const whole = new Map<string, string>();
  const unreached: string[] = [];
  const untested: string[] = [];
  const onPurpose = (o.untested ?? []).map(globToRegExp);
  const flat = new Map<string, string>();
  const owner = (f: string): string => (o.dirs ?? []).filter((d) => d && f.startsWith(`${d}/`)).sort((a, b) => b.length - a.length)[0] ?? '';
  const testsOf = (from: Iterable<string>): string[] => [...from].filter((x) => isTest.has(x));

  for (const f of matter) {
    if (CONFIG.test(f)) { whole.set(f, `test set-up changed: ${f}`); continue; }
    const asks = isTest.has(f) ? undefined : escalate.find((e) => e.re.test(f));
    if (asks) { whole.set(f, `${f} matches ${asks.glob}, which always runs the whole suite`); continue; }
    if (!g.files.has(f) && onPurpose.some((re) => re.test(f))) { untested.push(f); continue; }
    if (!g.files.has(f)) { whole.set(f, `${f} was deleted or moved`); continue; }
    let near = reachedFrom(g, f, o.steps);
    for (let n = o.steps ?? 0; n && n < 8 && ![...near].some((x) => isTest.has(x)); n++) near = reachedFrom(g, f, n + 1);
    const config = [...near].find((x) => CONFIG.test(x) && !x.endsWith('.py'));
    if (config) { whole.set(f, `test set-up uses ${f} (${config})`); continue; }
    const hits = new Set(testsOf(near));
    const stem = basename(f, extname(f));
    for (const t of tests) {
      const name = basename(t);
      if (name.startsWith(`${stem}.test.`) || name.startsWith(`${stem}.spec.`) || name === `test_${stem}.py` || name === `${stem}_test.py` || name === `${stem}_test.dart`) hits.add(t);
      if (f.endsWith('.go') && t.endsWith('_test.go') && dirname(t) === dirname(f)) hits.add(t);
    }
    if (!hits.size && onPurpose.some((re) => re.test(f))) { untested.push(f); continue; }
    if (isTest.has(f)) { picked.add(f); reasons.push(`${f}: the test itself changed`); }
    else if (hits.size) reasons.push(`${f}: ${hits.size} test file(s) reach it`);
    else if (!CODE.test(f)) {
      const by = naming(g, f, flat);
      for (const n of by) for (const t of testsOf([n, ...reachedFrom(g, n, o.steps)])) hits.add(t);
      if (hits.size) reasons.push(`${f}: ${hits.size} test file(s) name its folder`);
      else unreached.push(f);
    } else unreached.push(f);
    for (const h of hits) picked.add(h);
  }
  // One line for them all: a list of a hundred files says no more than its first five.
  if (unreached.length) {
    const why = `no test reaches ${unreached.slice(0, 5).join(', ')}${unreached.length > 5 ? ` and ${unreached.length - 5} more` : ''}, so every test ${o.dirs?.some(Boolean) ? 'of that project ' : ''}runs`;
    for (const f of unreached) whole.set(f, why);
  }
  if (untested.length) reasons.push(`${untested.length} changed file(s) have no test on purpose (tests.untested): ${untested.slice(0, 3).join(', ')}${untested.length > 3 ? ' ...' : ''}`);
  const owners = new Set([...matter.map(owner), '']);
  const tops = [...new Set([...g.files].filter((f) => f.includes('/')).map((f) => f.slice(0, f.indexOf('/'))))];
  const code = matter.filter((f) => !untested.includes(f));
  const scanning = tests.filter((t) => !picked.has(t) && owners.has(owner(t)) && code.some((f) => couldList(g.text(t), f, tops)));
  if (scanning.length) reasons.push(`${scanning.length} test file(s) list the source tree and could read a changed file: ${scanning.slice(0, 3).join(', ')}${scanning.length > 3 ? ' ...' : ''}`);
  for (const t of scanning) picked.add(t);
  const sorted = [...picked].sort();
  if (whole.size) return { mode: 'all', tests, reasons: [...new Set(whole.values()), ...reasons], whole: [...whole.keys()], picked: sorted };
  return { mode: 'selected', tests: sorted, reasons, whole: [], picked: sorted };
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
  if ((s.runner === 'vitest' || s.runner === 'jest') && /^(npx\s+)?(vitest(\s+run)?|jest)(\s+(--config[= ]\S+|-\S+))*$/.test(body)) return `${s.command}${/^npm /.test(s.command) ? ' --' : ''} ${quote(files)}`;
  if (s.runner === 'angular' && /^(npx\s+)?ng test(\s+--?[\w-]+(=\S+)?)*$/.test(body)) return `${s.command}${/^npm /.test(s.command) ? ' --' : ''} ${files.map((f) => `--include=${JSON.stringify(f)}`).join(' ')}`;
  if (s.runner === 'flutter' && /^flutter test(\s+--?\S+)*$/.test(s.command)) return `${s.command} ${quote(files)}`;
  if (s.runner === 'pytest' && /^((python3?|py|uv run|poetry run)\s+)?(-m\s+)?pytest(\s+-\S+)*$/.test(s.command)) return `${s.command} ${quote(files)}`;
  if (s.runner === 'go' && /^go test(\s+-\S+)*\s+\.\/\.\.\.$/.test(s.command)) return s.command.replace('./...', [...new Set(files.map((f) => `./${dirname(f)}`))].join(' '));
  return null;
}

/** The test files a node:test command names by glob or path; null where it names none and so runs what it finds. */
export function namedBy(body: string): ((file: string) => boolean) | null {
  const words = (body.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).slice(1).filter((w) => !w.startsWith('-')).map((w) => w.replace(/^["']|["']$/g, '').replace(/^\.\//, ''));
  if (!/^node\s/.test(body) || !words.length || words.some((w) => !/[*]|\.[cm]?[jt]sx?$/.test(w))) return null;
  const globs = words.map(globToRegExp);
  return (file) => globs.some((re) => re.test(file));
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

/** The test files that failed, by path from the suite's folder, or null when the output does not account for every failure. */
export function failedFiles(output: string, dir: string, failures: number | undefined): string[] | null {
  const files: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const m = /^test at (.+?):\d+:\d+$/.exec(line) ?? /^\s*location: '(.+?):\d+:\d+'$/.exec(line) ?? /^(?:FAILED|ERROR) ([^\s:]+\.py)(?:::|\s|$)/.exec(line) ?? /^\s*FAIL\s+(?:\|[^|]+\|\s+)?(\S+\.[cm]?[jt]sx?)(?:\s|$)/.exec(line) ?? /^\s+(\S+_test\.dart): /.exec(line);
    if (m) files.push((isAbsolute(m[1]!) ? relative(dir, m[1]!) : m[1]!).replace(/\\/g, '/').replace(/^\.\//, ''));
  }
  return failures && files.length >= failures ? [...new Set(files)] : null;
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
