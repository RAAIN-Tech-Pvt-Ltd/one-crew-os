/**
 * What the test history on this machine says needs a person: suites that take longer than they did, test files that
 * fail and pass on the same code, and files the choice of tests missed. Evidence to act on, never a reason to delete.
 */
import { flakyCases, type TestRun } from './tests.ts';
import type { FileEntry } from './ledger.ts';

const GROWTH = 1.25;
const RECENT = 5;

export interface TestReport {
  runs: number;
  suites: { id: string; runs: number; medianMs: number; longestMs: number; wasMs: number | null; growing: boolean }[];
  files: { ran: number; reused: number };
  flaky: { file: string; flakes: number; runs: number }[];
  failing: string[];
  gaps: string[];
  cases: ReturnType<typeof flakyCases>;
}

const median = (v: number[]): number => { const s = [...v].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };

export function testReport(runs: TestRun[], entries: Record<string, Record<string, FileEntry>>): TestReport {
  const whole = new Map<string, number[]>();
  const files = { ran: 0, reused: 0 };
  for (const r of runs.flatMap((x) => x.results)) {
    if (r.suite.files) { files.ran += r.reused ? 0 : r.suite.files.length; files.reused += r.suite.held?.files ?? 0; }
    // Only runs of the whole suite compare with each other.
    else if (r.attempts.length) whole.set(r.suite.id, [...(whole.get(r.suite.id) ?? []), r.attempts.at(-1)!.ms]);
  }
  const suites = [...whole].map(([id, ms]) => {
    const now = ms.slice(-RECENT);
    const before = ms.slice(-2 * RECENT, -RECENT);
    const wasMs = before.length >= 3 ? median(before) : null;
    return { id, runs: ms.length, medianMs: median(now), longestMs: Math.max(...now), wasMs, growing: wasMs !== null && median(now) > 5000 && median(now) > GROWTH * wasMs };
  }).sort((a, b) => b.medianMs - a.medianMs);
  const each = Object.entries(entries).flatMap(([suite, of]) => Object.entries(of).map(([f, e]) => ({ file: `${suite}: ${f}`, e })));
  return {
    runs: runs.length, suites, files,
    flaky: each.filter((x) => x.e.flakes).sort((a, b) => b.e.flakes - a.e.flakes).map((x) => ({ file: x.file, flakes: x.e.flakes, runs: x.e.runs })),
    failing: each.filter((x) => !x.e.ok).map((x) => x.file),
    gaps: [...new Set(runs.flatMap((r) => r.gaps ?? []))],
    cases: flakyCases(runs),
  };
}

export function formatTestReport(r: TestReport): string {
  if (!r.runs) return 'No test runs recorded on this machine yet. Run: onecrew tests';
  const s = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;
  const list = (title: string, lines: string[]): string => [title, ...(lines.length ? lines.slice(0, 12).map((l) => `  ${l}`) : ['  none'])].join('\n');
  const all = r.files.ran + r.files.reused;
  return [
    list(`Whole suites, slowest first (${r.runs} runs on this machine)`, r.suites.map((x) => `${x.id}  ${s(x.medianMs)} median, ${s(x.longestMs)} longest${x.growing ? `  GROWING, from ${s(x.wasMs!)}` : ''}`)),
    list('Chosen test files', all ? [`${r.files.ran} run, ${r.files.reused} reused (${Math.round((100 * r.files.reused) / all)}%)`] : []),
    list('Flaky files: failed and passed on the same code. Fix the cause', r.flaky.map((x) => `${x.file}  ${x.flakes} time(s) in ${x.runs} runs`)),
    list('Failing when last run', r.failing),
    list('Failed though the change did not choose them: a gap in the choice, or broken before', r.gaps),
  ].join('\n\n');
}
