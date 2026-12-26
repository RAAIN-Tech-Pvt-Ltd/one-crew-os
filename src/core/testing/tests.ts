/**
 * Testing and verification: find the tests a repository already has, run the right tier, and record each run as
 * evidence (command, exit code, duration, counts). Rules that keep the evidence honest:
 *   - a suite that did not run is `skipped`, never passed;
 *   - retries happen only when configured, every attempt is recorded, and a pass after a retry is `flaky`;
 *   - changed-only selection is partial and says so; previously failing suites always run, and the base branch or a
 *     change to shared configuration runs everything. Where the runner takes files, a suite runs only the test files
 *     the change reaches (affected.ts).
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { dataHome, workspacePaths } from '../paths.ts';
import { discoverScripts } from '../scripts.ts';
import type { ScriptDef } from '../scripts.ts';
import { touchedPaths } from '../standards/checks.ts';
import type { StandardsOptions } from '../standards/options.ts';
import { affectedTests, failedCases, failedFiles, namedBy, narrowCommand, under } from './affected.ts';
import { discoverProjects } from '../workspace.ts';
import { together, type Passes } from './passes.ts';

export type TestTier = 'unit' | 'integration' | 'e2e';
export type Selection = TestTier | 'changed' | 'all';

export interface Suite {
  /** `<project>/<script>`: stable across runs, used for history. */
  id: string;
  project: string;
  dir: string;
  tier: TestTier;
  command: string;
  runner: string;
  /** The script's own text, where the project declares one. */
  body?: string;
  /** The test files this run is limited to, from the suite's folder. */
  files?: string[];
  /** The suite's own command, when `command` is limited to files. */
  original?: string;
  /** Files among `files` that the change does not reach, run in turn to test the choice. */
  turn?: string[];
  /** Chosen files left out because their pass still holds, and the oldest of those passes. */
  held?: { files: number; at: number };
  /** declared by the project, or a standard command for its ecosystem. */
  source: 'declared' | 'standard';
}

const TEST_SCRIPT = /^(test|tests|unit|integration|e2e|spec)([:._-].*)?$|^(test|e2e)$|[:._-](test|e2e|integration)$|^(pytest|go-test|cargo-test|dotnet-test|flutter-test|gradle-test|maven-test|ruby-test|artisan-test|mix-test|swift-test|django-test)$/i;
const NOT_A_RUN = /(watch|headed|coverage|update|snapshot|debug|ui|open|report|install|ci-setup)/i;

/**
 * Names that end in "test" because of where they act, not what they check: promoting, deploying or releasing to a
 * test environment. Running one as a test would change that environment.
 */
export const CHANGES_THINGS = /(^|[:._-])(promote|deploy|release|publish|rollback|provision|migrate|push|seed)([:._-]|$)|[:._-]to[:._-](test|e2e|integration)$/i;

export function tierOf(name: string, body: string): TestTier {
  const t = `${name} ${body}`.toLowerCase();
  if (/\be2e\b|playwright|cypress|webdriver|detox|maestro|integration_test/.test(t)) return 'e2e';
  if (/integration|\bint\b|api-test|contract/.test(t)) return 'integration';
  return 'unit';
}

export function runnerOf(s: Pick<ScriptDef, 'name' | 'command' | 'detail'>): string {
  const t = `${s.name} ${s.detail} ${s.command}`.toLowerCase();
  for (const [re, name] of [
    [/playwright/, 'playwright'], [/cypress/, 'cypress'], [/\bng test\b/, 'angular'], [/vitest/, 'vitest'], [/jest/, 'jest'], [/mocha/, 'mocha'], [/\bnode\s([^|&;]*\s)?--test(\s|$)|node:test/, 'node:test'],
    [/pytest/, 'pytest'], [/go test/, 'go'], [/cargo test/, 'cargo'], [/dotnet test/, 'dotnet'], [/flutter test/, 'flutter'], [/gradle/, 'gradle'],
    [/mvn|mvnw/, 'maven'], [/rspec|rake test/, 'ruby'], [/phpunit|artisan test/, 'php'], [/mix test/, 'elixir'], [/swift test/, 'swift'], [/manage\.py test/, 'django'],
  ] as const) if (re.test(t)) return name;
  return 'script';
}

/** Every test suite in the workspace's projects (and the root), from what they declare. Nothing is executed. */
export function detectSuites(root: string): Suite[] {
  const projects = discoverProjects(root, {});
  const suites: Suite[] = [];
  const seen = new Set<string>();
  for (const p of projects) {
    const scripts = discoverScripts(p.dir);
    const declared = scripts.filter((s) => s.source !== 'standard');
    for (const s of scripts) {
      if (!TEST_SCRIPT.test(s.name) || NOT_A_RUN.test(s.name) || CHANGES_THINGS.test(s.name) || s.service) continue;
      // A standard command is only offered when the project declares no test script of its own.
      if (s.source === 'standard' && declared.some((d) => TEST_SCRIPT.test(d.name) && !NOT_A_RUN.test(d.name))) continue;
      if (/^(test|tests)$/i.test(s.name) && declared.some((d) => d !== s && /^test[:._-](unit|all)$/i.test(d.name))) continue;
      const id = `${p.name}/${s.name}`;
      if (seen.has(id)) continue;
      seen.add(id);
      suites.push({ id, project: p.name, dir: s.cwd, tier: tierOf(s.name, s.detail), command: s.command, runner: runnerOf(s), body: s.detail, source: s.source === 'standard' ? 'standard' : 'declared' });
    }
  }
  return suites;
}

// ---- counts from the output of common runners ---------------------------------------------------------------------

export interface Counts { passed: number; failed: number; skipped: number }

export function parseCounts(output: string): Counts | null {
  const n = (re: RegExp) => { const m = re.exec(output); return m ? Number(m[1]) : null; };
  // node:test, by its spec reporter or as TAP (what it writes to a pipe before Node 23)
  const nodePass = n(/^(?:ℹ|#) pass (\d+)/m); const nodeFail = n(/^(?:ℹ|#) fail (\d+)/m);
  if (nodePass !== null && nodeFail !== null) return { passed: nodePass, failed: nodeFail, skipped: (n(/^(?:ℹ|#) skipped (\d+)/m) ?? 0) + (n(/^(?:ℹ|#) todo (\d+)/m) ?? 0) };
  // jest / vitest: "Tests:  1 failed, 2 skipped, 10 passed, 13 total" / "Tests  10 passed | 1 failed (11)"
  const jest = /Tests:?\s+([^\n]*?(?:passed|failed)[^\n]*)/.exec(output);
  if (jest) {
    const line = jest[1] ?? '';
    const g = (w: string) => Number(new RegExp(`(\\d+) ${w}`).exec(line)?.[1] ?? 0);
    return { passed: g('passed'), failed: g('failed'), skipped: g('skipped') + g('todo') };
  }
  // pytest: "=== 3 failed, 10 passed, 1 skipped in 0.12s ==="
  const py = /=+ ([^=\n]*(?:passed|failed|error)[^=\n]*) in [\d.]+s/.exec(output);
  if (py) {
    const line = py[1] ?? '';
    const g = (w: string) => Number(new RegExp(`(\\d+) ${w}`).exec(line)?.[1] ?? 0);
    return { passed: g('passed'), failed: g('failed') + g('errors?'), skipped: g('skipped') + g('xfailed') };
  }
  // cargo: "test result: ok. 5 passed; 0 failed; 1 ignored"
  const cargo = [...output.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored/g)];
  if (cargo.length) return cargo.reduce((a, m) => ({ passed: a.passed + Number(m[1]), failed: a.failed + Number(m[2]), skipped: a.skipped + Number(m[3]) }), { passed: 0, failed: 0, skipped: 0 });
  // go: one line per package
  const goOk = [...output.matchAll(/^ok\s+\S+/gm)].length; const goFail = [...output.matchAll(/^FAIL\s+\S+/gm)].length;
  if (goOk + goFail) return { passed: goOk, failed: goFail, skipped: [...output.matchAll(/^\?\s+\S+\s+\[no test files\]/gm)].length };
  // dotnet: "Passed!  - Failed: 0, Passed: 12, Skipped: 0"
  const dn = /Failed:\s*(\d+),\s*Passed:\s*(\d+),\s*Skipped:\s*(\d+)/.exec(output);
  if (dn) return { passed: Number(dn[2]), failed: Number(dn[1]), skipped: Number(dn[3]) };
  // flutter / dart: "+12 -1: Some tests failed." or "+12: All tests passed!"
  const fl = /\+(\d+)(?: ~(\d+))?(?: -(\d+))?: (?:All tests passed|Some tests failed)/.exec(output);
  if (fl) return { passed: Number(fl[1]), failed: Number(fl[3] ?? 0), skipped: Number(fl[2] ?? 0) };
  return null;
}

// ---- running ------------------------------------------------------------------------------------------------------

export interface Attempt { exitCode: number; ms: number; counts: Counts | null; tail: string[]; failed?: string[]; /** The test files that failed, when the output names all of them. */ files?: string[] }

export interface SuiteResult {
  suite: Suite;
  status: 'pass' | 'fail' | 'flaky' | 'skip';
  attempts: Attempt[];
  why?: string;
  /** When these exact inputs passed; the suite did not run now. */
  reused?: number;
}

export interface TestRun {
  at: number;
  /** Fingerprint of the change that was tested, so a case that passed and failed on the same code shows as flaky. */
  change?: string;
  selection: Selection;
  partial: boolean;
  notes: string[];
  results: SuiteResult[];
  /** Test files that failed although the change would not have chosen them. */
  gaps?: string[];
  ok: boolean;
}

export type Runner = (command: string, cwd: string, timeoutMs: number) => Promise<{ exitCode: number; output: string; ms: number }>;

export const shellRunner: Runner = (command, cwd, timeoutMs) => new Promise((resolve) => {
  const start = Date.now();
  const child = spawn(command, { cwd, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: process.env.CI ?? '1', FORCE_COLOR: '0' } });
  let out = '';
  const keep = (d: Buffer) => { out = (out + d.toString()).slice(-64_000); };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  const timer = setTimeout(() => { out += `\n[onecrew: stopped after ${Math.round(timeoutMs / 1000)}s]`; child.kill(); }, timeoutMs);
  child.on('error', (err) => { clearTimeout(timer); resolve({ exitCode: 127, output: `could not run: ${err.message}`, ms: Date.now() - start }); });
  child.on('exit', (code) => { clearTimeout(timer); resolve({ exitCode: code ?? 1, output: out, ms: Date.now() - start }); });
});

export interface RunOptions {
  retries?: number;
  timeoutMs?: number;
  runner?: Runner;
  onSuite?: (s: Suite) => void;
  /** Passes of earlier runs to reuse, and to add to. End-to-end suites depend on running services and are never reused. */
  passes?: () => Passes;
  root?: string;
  /** How many projects' suites run at once. */
  jobs?: number;
  /** How long a suite took before, in milliseconds: the longest starts first. */
  weight?: (s: Suite) => number;
}

/** The longest command one start takes: cmd.exe stops at 8191 characters and Linux at 128 KiB for one argument, and a package script is passed on quoted once more. */
const COMMAND_LIMIT = process.platform === 'win32' ? 6000 : 100_000;

/** The commands that run a suite: one, or several over parts of its files when naming them all makes it too long to start. */
export function commandsOf(s: Suite, limit = COMMAND_LIMIT): string[] {
  if (s.command.length <= limit || !s.files || s.files.length < 2) return [s.command];
  const parts = (files: string[]): string[] | null => {
    const command = narrowCommand({ command: s.original ?? s.command, runner: s.runner, body: s.body ?? '' }, files);
    if (!command) return null;
    if (command.length <= limit || files.length < 2) return [command];
    const half = Math.ceil(files.length / 2), a = parts(files.slice(0, half)), b = parts(files.slice(half));
    return a && b && [...a, ...b];
  };
  return parts(s.files) ?? [s.command];
}

/** Lines of output kept: a CI log is the only place its failure can be read. */
const TAIL = process.env.GITHUB_ACTIONS || process.env.GITLAB_CI ? 400 : 15;

export async function runSuites(suites: Suite[], o: RunOptions = {}): Promise<SuiteResult[]> {
  const run = o.runner ?? shellRunner;
  const retries = Math.max(0, Math.min(o.retries ?? 0, 5));
  const before = o.passes?.();
  const place = (s: Suite): string => relative(o.root!, s.dir).replace(/\\/g, '/');
  const one = async (suite: Suite): Promise<SuiteResult> => {
    if (suite.held && !suite.files?.length) return { suite, status: 'pass', attempts: [], reused: suite.held.at, why: `reused: its ${suite.held.files} chosen test file(s) passed within a day, and nothing that reaches them changed since; run with --no-cache to run them again` };
    const known = before && o.root && suite.tier !== 'e2e' ? before.key(suite.command, place(suite)) : null;
    const at = before?.passedAt(known);
    if (at) return { suite, status: 'pass', attempts: [], reused: at, why: `reused: passed at ${new Date(at).toISOString().slice(0, 16)}Z on the same files; run with --no-cache to run it again` };
    o.onSuite?.(suite);
    const attempts: Attempt[] = [];
    for (let i = 0; i <= retries; i++) {
      // Every part runs, also after one failed, so that one run names everything that is broken.
      const ran: { exitCode: number; output: string; ms: number; counts: Counts | null }[] = [];
      for (const command of commandsOf(suite)) { const r = await run(command, suite.dir, o.timeoutMs ?? 30 * 60_000); ran.push({ ...r, counts: parseCounts(r.output) }); }
      const broken = ran.filter((r) => r.exitCode);
      const files = broken.map((r) => failedFiles(r.output, suite.dir, r.counts?.failed));
      const counts = ran.reduce<Counts | null>((a, { counts: c }) => a && c && { passed: a.passed + c.passed, failed: a.failed + c.failed, skipped: a.skipped + c.skipped }, { passed: 0, failed: 0, skipped: 0 });
      attempts.push({
        exitCode: broken[0]?.exitCode ?? 0, ms: ran.reduce((n, r) => n + r.ms, 0), counts, tail: (broken.length ? broken : ran.slice(-1)).flatMap((r) => r.output.trim().split(/\r?\n/).slice(-TAIL)),
        ...(broken.length ? { failed: broken.flatMap((r) => failedCases(r.output)) } : {}), ...(broken.length && files.every((f) => f) ? { files: files.flatMap((f) => f!) } : {}),
      });
      if (!broken.length) break;
    }
    const last = attempts.at(-1) as Attempt;
    const status = last.exitCode !== 0 ? 'fail' : attempts.length > 1 ? 'flaky' : 'pass';
    if (known) before!.record(status === 'pass' ? o.passes!().keyAfter(before!, suite.command, place(suite)) : known, status === 'pass');
    return { suite, status, attempts, ...(status === 'flaky' ? { why: `failed ${attempts.length - 1} time(s), then passed: a flaky suite, not a clean pass` } : {}) };
  };
  // End-to-end suites share ports and services, so they wait until the others are done and run one at a time.
  const quick = suites.filter((s) => s.tier !== 'e2e');
  const done = new Map<Suite, SuiteResult>();
  for (const r of await together(quick, (s) => s.dir, o.jobs ?? 1, one, o.weight)) done.set(r.suite, r);
  for (const s of suites) if (s.tier === 'e2e') done.set(s, await one(s));
  return suites.map((s) => done.get(s)!);
}

// ---- selection ----------------------------------------------------------------------------------------------------

/** Files outside every project, or shared configuration, can affect anything: their change runs everything. */
export const SHARED = /(^|\/)(package(-lock)?\.json|pnpm-(lock|workspace)\.yaml|yarn\.lock|bun\.lockb?|tsconfig[^/]*\.json|go\.work(\.sum)?|Cargo\.(toml|lock)|pyproject\.toml|requirements[^/]*\.txt|(poetry|uv|Pipfile|composer|Gemfile|pubspec)\.lock|pubspec\.yaml|composer\.json|Gemfile|pom\.xml|(build|settings)\.gradle(\.kts)?|gradle\.properties|Directory\.Build\.props|global\.json|\.gitlab-ci\.yml|azure-pipelines\.yml)$|^\.(github\/(workflows|actions)|onecrew|circleci)\//;

export interface Plan {
  suites: Suite[];
  skipped: { suite: Suite; why: string }[];
  partial: boolean;
  notes: string[];
  /** Files that are not documents changed, so a run without any suite proves nothing and is a failure. */
  owed?: boolean;
}

export interface PlanOptions {
  base: string; branch: string; previouslyFailing: string[]; files?: string[];
  /** The test files that failed last time, by suite, where they are known. */
  failingFiles?: Record<string, string[]>;
  /** `tests.escalate`, `tests.untested` and `tests.steps` of the repository. */
  escalate?: string[]; untested?: string[]; steps?: number;
}

const DOCUMENT = /\.(md|mdx|txt|rst)$/i;

export function plan(root: string, all: Suite[], selection: Selection, o: PlanOptions): Plan {
  const notes: string[] = [];
  const everything = (why: string): Plan => ({ suites: all, skipped: [], partial: false, notes: [why], owed: true });
  if (selection === 'all') return { suites: all, skipped: [], partial: false, notes };
  if (selection !== 'changed') {
    const suites = all.filter((s) => s.tier === selection);
    return { suites, skipped: all.filter((s) => s.tier !== selection).map((s) => ({ suite: s, why: `not a ${selection} suite` })), partial: true, notes };
  }
  // A suite that failed runs its failing files again; all of it when which files failed is unknown or one is gone.
  const again = (s: Suite, files: string[]): Suite => {
    const known = o.failingFiles?.[s.id];
    return known?.length && known.every((f) => existsSync(join(s.dir, f))) ? narrow(s, [...new Set([...files, ...known])]) : s;
  };
  if (o.branch === o.base) return everything(`on the base branch ${o.base}: everything runs`);
  const files = o.files ?? touchedPaths(root, o.base);
  if (!files.length) { notes.push('no changed files: nothing selected (run --all to run everything)'); return { suites: all.filter((s) => o.previouslyFailing.includes(s.id)).map((s) => again(s, [])), skipped: [], partial: true, notes }; }
  const shared = files.filter((f) => SHARED.test(f) && !DOCUMENT.test(f) || /(^|\/)requirements[^/]*\.txt$/.test(f));
  if (shared.length) return everything(`shared configuration changed (${shared.slice(0, 3).join(', ')}): everything runs`);

  const rel = (s: Suite): string => relative(root, s.dir).replace(/\\/g, '/');
  const dirs = [...new Set(all.map(rel))];
  const owner = (f: string): string => dirs.filter((d) => d && f.startsWith(`${d}/`)).sort((a, b) => b.length - a.length)[0] ?? '';
  const reach = affectedTests(root, files, { dirs, ...(o.escalate ? { escalate: o.escalate } : {}), ...(o.untested ? { untested: o.untested } : {}), ...(o.steps ? { steps: o.steps } : {}) });
  const code = files.filter((f) => !DOCUMENT.test(f));
  const touched = new Set(code.map(owner));
  const whole = new Set((reach.whole ?? code).map(owner));
  // A file outside every project with tests that no test reaches can matter to any of them.
  if (whole.has('') && !dirs.includes('')) return everything(reach.reasons[0]!);
  const reached = new Set(reach.picked.map(owner));
  const chosen = new Map<Suite, string[]>(all.map((s) => [s, own(root, s, all, reach.picked.filter((t) => owner(t) === rel(s)))]));
  const picked = all.filter((s) => {
    if (o.previouslyFailing.includes(s.id) || whole.has(rel(s))) return true;
    if (!touched.has(rel(s)) && !reached.has(rel(s))) return false;
    // Another suite of this project holds every test the change reaches, and this one's runner is known to hold none.
    return !(reached.has(rel(s)) && !chosen.get(s)!.length && KNOWN.has(s.runner));
  });
  const suites = picked.map((s) => (whole.has(rel(s)) ? s : o.previouslyFailing.includes(s.id) ? again(s, chosen.get(s)!) : narrow(s, chosen.get(s)!)));
  if (picked.length) notes.push(...reach.reasons.slice(0, 5), ...(reach.reasons.length > 5 ? [`and ${reach.reasons.length - 5} more`] : []));
  if (o.previouslyFailing.length) notes.push(`what failed last time always runs again: ${o.previouslyFailing.join(', ')}`);
  if (o.steps) notes.push(`only tests within ${o.steps} link(s) of a change were chosen (tests.steps); the others wait for the run of everything`);
  notes.push('changed-only selection is partial: it can miss an effect through a dependency. Run everything nightly and before a release (tests --all).');
  return { suites, skipped: all.filter((s) => !picked.includes(s)).map((s) => ({ suite: s, why: 'not affected by the changed files' })), partial: true, notes, owed: code.length > 0 };
}

/** Runners whose test files are recognized by name. */
const KNOWN = new Set(['node:test', 'vitest', 'jest', 'pytest', 'flutter', 'angular']);

/** The chosen test files that belong to suite `s`, from its folder: a suite that names its files has those, and leaves the rest to the others. */
function own(root: string, s: Suite, all: Suite[], tests: string[]): string[] {
  const names = (x: Suite) => (x.runner === 'node:test' ? namedBy(x.body ?? '') : null);
  const files = under(root, s.dir, tests).filter((f) => (s.tier === 'e2e') === E2E_FILE.test(f));
  const mine = names(s);
  if (mine) return files.filter(mine);
  const others = all.filter((x) => x !== s && x.dir === s.dir).map(names).filter((x) => x !== null);
  return files.filter((f) => !others.some((has) => has(f)));
}

/** Every test file suite `s` runs, or null when its command cannot be limited to files or what it runs is unknown. */
export function filesOf(root: string, s: Suite, all: Suite[], tests: string[]): string[] | null {
  if (!KNOWN.has(s.runner) || !narrowCommand({ command: s.original ?? s.command, runner: s.runner, body: s.body ?? '' }, ['x'])) return null;
  const dirs = [...new Set(all.map((x) => relative(root, x.dir).replace(/\\/g, '/')))].filter((d) => d && d !== relative(root, s.dir).replace(/\\/g, '/'));
  const inner = tests.filter((t) => !dirs.some((d) => t.startsWith(`${d}/`) && d.startsWith(relative(root, s.dir).replace(/\\/g, '/'))));
  return own(root, s, all, inner);
}

/** The suite limited to `files`, where its command can be; otherwise the suite as it is. */
function narrow(s: Suite, files: string[]): Suite {
  const command = files.length ? narrowCommand({ command: s.command, runner: s.runner, body: s.body ?? '' }, files) : null;
  return command ? { ...s, command, original: s.original ?? s.command, files } : s;
}

/** An end-to-end test belongs to its own runner: given to the unit runner it fails, or runs twice. */
const E2E_FILE = /(^|\/)(e2e|playwright|cypress|integration_test)\//;

/** The narrowest tier that would prove a change, with the reason. A suggestion; the choice is the developer's. */
export function advise(files: string[]): { tier: Selection | 'none'; why: string } {
  if (!files.length) return { tier: 'none', why: 'nothing changed' };
  if (files.every((f) => /\.(md|mdx|txt|rst)$/i.test(f))) return { tier: 'none', why: 'documentation only: onecrew standards check covers links and headings' };
  if (files.some((f) => SHARED.test(f))) return { tier: 'all', why: 'shared configuration or dependencies changed; any suite can be affected' };
  if (files.some((f) => /(^|\/)(e2e|playwright|cypress|integration_test)\//i.test(f) || /\.(tsx|jsx|vue|svelte|css|scss|html)$/i.test(f))) return { tier: 'e2e', why: 'user-facing code or end-to-end tests changed; a unit test cannot show the screen works' };
  if (files.some((f) => /(^|\/)(migrations?|db|database|api|routes?|controllers?|handlers?|server)\//i.test(f) || /\.sql$/i.test(f))) return { tier: 'integration', why: 'data or API boundaries changed; prove them against the real thing' };
  return { tier: 'changed', why: 'code inside projects changed; their unit suites (and anything that failed before) prove it' };
}

// ---- evidence -----------------------------------------------------------------------------------------------------

function historyFile(root: string): string {
  const dir = workspacePaths(root, dataHome()).dir;
  mkdirSync(dir, { recursive: true });
  return join(dir, 'tests.json');
}

export function history(root: string): TestRun[] {
  try { return JSON.parse(readFileSync(historyFile(root), 'utf8')) as TestRun[]; } catch { return []; }
}

/** The test files that failed in each suite's last run, where its output named all of them. */
export function failingFiles(root: string): Record<string, string[]> {
  const last: Record<string, string[]> = {};
  for (const run of history(root)) for (const r of run.results) if (r.status !== 'skip') last[r.suite.id] = r.attempts.find((a) => a.exitCode !== 0)?.files ?? [];
  return last;
}

export function previouslyFailing(root: string): string[] {
  const last = new Map<string, string>();
  for (const run of history(root)) for (const r of run.results) last.set(r.suite.id, r.status);
  return [...last.entries()].filter(([, s]) => s === 'fail' || s === 'flaky').map(([id]) => id);
}

/** Cases that both passed and failed on the same code: in one run's retries, or in two runs of the same change. */
export function flakyCases(runs: TestRun[]): { suite: string; name: string; flips: number; failed: number }[] {
  const groups = new Map<string, Attempt[]>();
  runs.forEach((run, i) => {
    for (const r of run.results) {
      if (r.status === 'skip') continue;
      const key = JSON.stringify([r.suite.id, run.change ?? `run ${i}`, r.suite.files ?? 'all']);
      groups.set(key, [...(groups.get(key) ?? []), ...r.attempts]);
    }
  });
  const out = new Map<string, { suite: string; name: string; flips: number; failed: number }>();
  for (const [key, attempts] of groups) {
    const suite = (JSON.parse(key) as string[])[0]!;
    for (const name of new Set(attempts.flatMap((a) => a.failed ?? []))) {
      const failed = attempts.filter((a) => a.failed?.includes(name)).length;
      // An attempt that failed without naming a case proves nothing about this one.
      const passed = attempts.filter((a) => a.exitCode === 0 || (a.failed?.length && !a.failed.includes(name))).length;
      if (!passed) continue;
      const id = `${suite}\0${name}`;
      const f = out.get(id) ?? { suite, name, flips: 0, failed: 0 };
      out.set(id, { ...f, flips: f.flips + 1, failed: f.failed + failed });
    }
  }
  return [...out.values()].sort((a, b) => b.flips - a.flips || b.failed - a.failed || a.name.localeCompare(b.name));
}

/**
 * How long a passing run of these suites took the last times, in milliseconds; null when one was never measured. For a
 * choice of files that never ran together, the time of the run nearest to it in number of files.
 */
export function measuredMs(suites: Suite[], runs: TestRun[]): number | null {
  let total = 0;
  for (const s of suites) {
    if (s.files && !s.files.length) continue;
    const passed = runs.flatMap((r) => r.results).filter((r) => r.status === 'pass' && !r.reused && r.suite.id === s.id);
    const exact = passed.filter((r) => JSON.stringify(r.suite.files) === JSON.stringify(s.files));
    const far = (r: SuiteResult): number => Math.abs(r.suite.files!.length - s.files!.length);
    const near = s.files ? passed.filter((r) => r.suite.files).sort((a, b) => far(a) - far(b)).slice(0, 1) : [];
    const ms = (exact.length ? exact.slice(-5) : near).map((r) => r.attempts.at(-1)!.ms);
    if (!ms.length) return null;
    total += ms.reduce((a, b) => a + b, 0) / ms.length;
  }
  return total;
}

export function recordRun(root: string, run: TestRun): void {
  const runs = [...history(root), { ...run, results: run.results.map((r) => ({ ...r, attempts: r.attempts.map((a) => ({ ...a, tail: a.tail.slice(-5) })) })) }].slice(-30);
  try { writeFileSync(historyFile(root), JSON.stringify(runs)); } catch { /* evidence that cannot be stored must not fail the run */ }
}

export function summarizeRun(run: TestRun): string {
  const c = (s: SuiteResult['status']) => run.results.filter((r) => r.status === s).length;
  const counts = run.results.reduce((a, r) => { const x = r.attempts.at(-1)?.counts; return x ? { p: a.p + x.passed, f: a.f + x.failed, s: a.s + x.skipped } : a; }, { p: 0, f: 0, s: 0 });
  const reused = run.results.filter((r) => r.reused).length;
  return `${c('pass') - reused} suite(s) passed${reused ? `, ${reused} reused from an earlier pass` : ''}, ${c('fail')} failed, ${c('flaky')} flaky, ${c('skip')} skipped; tests counted: ${counts.p} passed, ${counts.f} failed, ${counts.s} skipped${run.partial ? ' (partial selection)' : ''}`;
}

export type { StandardsOptions };
