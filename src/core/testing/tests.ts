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
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { dataHome, workspacePaths } from '../paths.ts';
import { discoverScripts } from '../scripts.ts';
import type { ScriptDef } from '../scripts.ts';
import { changedFiles } from '../standards/checks.ts';
import type { StandardsOptions } from '../standards/options.ts';
import { affectedTests, failedCases, narrowCommand, under } from './affected.ts';
import { discoverProjects } from '../workspace.ts';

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
    [/playwright/, 'playwright'], [/cypress/, 'cypress'], [/vitest/, 'vitest'], [/jest/, 'jest'], [/mocha/, 'mocha'], [/node --test|node:test/, 'node:test'],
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
  // node:test
  const nodePass = n(/ℹ pass (\d+)/); const nodeFail = n(/ℹ fail (\d+)/);
  if (nodePass !== null && nodeFail !== null) return { passed: nodePass, failed: nodeFail, skipped: (n(/ℹ skipped (\d+)/) ?? 0) + (n(/ℹ todo (\d+)/) ?? 0) };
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

export interface Attempt { exitCode: number; ms: number; counts: Counts | null; tail: string[]; failed?: string[] }

export interface SuiteResult {
  suite: Suite;
  status: 'pass' | 'fail' | 'flaky' | 'skip';
  attempts: Attempt[];
  why?: string;
}

export interface TestRun {
  at: number;
  /** Fingerprint of the change that was tested, so a case that passed and failed on the same code shows as flaky. */
  change?: string;
  selection: Selection;
  partial: boolean;
  notes: string[];
  results: SuiteResult[];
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
}

export async function runSuites(suites: Suite[], o: RunOptions = {}): Promise<SuiteResult[]> {
  const run = o.runner ?? shellRunner;
  const retries = Math.max(0, Math.min(o.retries ?? 0, 5));
  const results: SuiteResult[] = [];
  for (const suite of suites) {
    o.onSuite?.(suite);
    const attempts: Attempt[] = [];
    for (let i = 0; i <= retries; i++) {
      const r = await run(suite.command, suite.dir, o.timeoutMs ?? 30 * 60_000);
      attempts.push({ exitCode: r.exitCode, ms: r.ms, counts: parseCounts(r.output), tail: r.output.trim().split(/\r?\n/).slice(-15), ...(r.exitCode ? { failed: failedCases(r.output) } : {}) });
      if (r.exitCode === 0) break;
    }
    const last = attempts.at(-1) as Attempt;
    const status = last.exitCode !== 0 ? 'fail' : attempts.length > 1 ? 'flaky' : 'pass';
    results.push({ suite, status, attempts, ...(status === 'flaky' ? { why: `failed ${attempts.length - 1} time(s), then passed: a flaky suite, not a clean pass` } : {}) });
  }
  return results;
}

// ---- selection ----------------------------------------------------------------------------------------------------

/** Files outside every project, or shared configuration, can affect anything: their change runs everything. */
const SHARED = /(^|\/)(package(-lock)?\.json|pnpm-(lock|workspace)\.yaml|yarn\.lock|tsconfig[^/]*\.json|\.github\/|\.onecrew\/|go\.work|Cargo\.lock|pyproject\.toml|poetry\.lock|uv\.lock|Directory\.Build\.props|global\.json)$/;

export interface Plan { suites: Suite[]; skipped: { suite: Suite; why: string }[]; partial: boolean; notes: string[] }

export function plan(root: string, all: Suite[], selection: Selection, o: { base: string; branch: string; previouslyFailing: string[]; files?: string[] }): Plan {
  const notes: string[] = [];
  if (selection === 'all') return { suites: all, skipped: [], partial: false, notes };
  if (selection !== 'changed') {
    const suites = all.filter((s) => s.tier === selection);
    return { suites, skipped: all.filter((s) => s.tier !== selection).map((s) => ({ suite: s, why: `not a ${selection} suite` })), partial: true, notes };
  }
  if (o.branch === o.base) { notes.push(`on the base branch ${o.base}: everything runs`); return { suites: all, skipped: [], partial: false, notes }; }
  const files = o.files ?? [...new Set([...changedFiles(root, 'working', o.base), ...changedFiles(root, 'pr', o.base)])];
  if (!files.length) { notes.push('no changed files: nothing selected (run --all to run everything)'); return { suites: all.filter((s) => o.previouslyFailing.includes(s.id)), skipped: [], partial: true, notes }; }
  const rel = (s: Suite) => relative(root, s.dir).replace(/\\/g, '/');
  if (files.some((f) => SHARED.test(f))) { notes.push('shared configuration changed: everything runs'); return { suites: all, skipped: [], partial: false, notes }; }
  const projectDirs = [...new Set(all.map(rel))].filter(Boolean);
  const outside = files.filter((f) => !projectDirs.some((d) => f === d || f.startsWith(d + '/')) && !/\.(md|txt)$/i.test(f));
  const rootSuites = all.filter((s) => rel(s) === '');
  const reach = affectedTests(root, files);
  const owner = (f: string) => projectDirs.filter((d) => f.startsWith(d + '/')).sort((a, b) => b.length - a.length)[0] ?? '';
  const reached = reach.mode === 'selected' ? new Set(reach.tests.map(owner)) : new Set<string>();
  const picked = all.filter((s) => {
    if (o.previouslyFailing.includes(s.id) || reached.has(rel(s))) return true;
    const d = rel(s);
    if (d === '') return outside.length > 0;
    return files.some((f) => f.startsWith(d + '/') && !/\.(md|txt)$/i.test(f));
  });
  const suites = picked.map((s) => (o.previouslyFailing.includes(s.id) || reach.mode === 'all' ? s : narrow(root, s, reach.tests.filter((t) => owner(t) === rel(s)))));
  if (suites.some((s) => s.files)) notes.push(...reach.reasons.slice(0, 5), ...(reach.reasons.length > 5 ? [`and ${reach.reasons.length - 5} more`] : []));
  else if (picked.length && reach.mode === 'all') notes.push(reach.reasons[0]!);
  if (o.previouslyFailing.length) notes.push(`suites that failed last time always run: ${o.previouslyFailing.join(', ')}`);
  if (outside.length && !rootSuites.length && !picked.length) notes.push(`${outside.length} changed file(s) belong to no project with tests: ${outside.slice(0, 3).join(', ')}`);
  notes.push('changed-only selection is partial: it can miss an effect through a dependency. CI and the base branch run everything.');
  return { suites, skipped: all.filter((s) => !picked.includes(s)).map((s) => ({ suite: s, why: 'not affected by the changed files' })), partial: true, notes };
}

/** The suite limited to the test files a change reaches, where its command can be; otherwise the suite as it is. */
function narrow(root: string, s: Suite, tests: string[]): Suite {
  const files = under(root, s.dir, tests);
  const command = files.length ? narrowCommand({ command: s.command, runner: s.runner, body: s.body ?? '' }, files) : null;
  return command ? { ...s, command, files } : s;
}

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

/** How long a passing run of these suites took the last times, in milliseconds; null when one was never measured. */
export function measuredMs(suites: Suite[], runs: TestRun[]): number | null {
  let total = 0;
  for (const s of suites) {
    const ms = runs.flatMap((r) => r.results).filter((r) => r.status === 'pass' && r.suite.id === s.id && JSON.stringify(r.suite.files) === JSON.stringify(s.files)).slice(-5).map((r) => r.attempts.at(-1)!.ms);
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
  return `${c('pass')} suite(s) passed, ${c('fail')} failed, ${c('flaky')} flaky, ${c('skip')} skipped; tests counted: ${counts.p} passed, ${counts.f} failed, ${counts.s} skipped${run.partial ? ' (partial selection)' : ''}`;
}

export type { StandardsOptions };
