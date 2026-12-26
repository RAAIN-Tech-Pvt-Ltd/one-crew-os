/**
 * The repository's own tests on the web: what the working change reaches, a run of just those or of everything, and
 * what the history says needs a person. A run is the `onecrew tests` command in a process of its own, so choosing among
 * thousands of files does not hold up the page, and the terminal reads the same history.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { onecrewEntry } from '../core/entry.ts';
import { killTree } from '../core/proc.ts';
import { callRepo } from '../core/repo/api.ts';
import type { TestReport } from '../core/testing/report.ts';
import type { Plan, TestRun } from '../core/testing/tests.ts';
import type { WebAction } from './server.ts';

/** Runs the onecrew command and gives back what it printed; replaced in tests. */
export type Crew = (args: string[], cwd: string) => { child?: ChildProcess; done: Promise<{ code: number; out: string; err: string }> };

const crew: Crew = (args, cwd) => {
  const child = spawn(process.execPath, [onecrewEntry(), ...args], { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.on('data', (d: Buffer) => { out += d.toString(); });
  child.stderr.on('data', (d: Buffer) => { err = (err + d.toString()).slice(-4000); });
  return { child, done: new Promise((ok) => { child.on('error', (e) => ok({ code: 127, out, err: e.message })); child.on('close', (code) => ok({ code: code ?? 1, out, err })); }) };
};

const SELECTIONS = ['changed', 'unit', 'integration', 'e2e', 'all'] as const;

const line = (r: TestRun) => ({
  at: r.at, selection: r.selection, ok: r.ok, gaps: r.gaps ?? [], notes: r.notes,
  suites: r.results.map((x) => {
    const last = x.attempts.at(-1);
    return { id: x.suite.id, status: x.status, why: x.why ?? '', reused: Boolean(x.reused), files: x.suite.files?.length ?? null, ms: x.attempts.reduce((n, a) => n + a.ms, 0), counts: last?.counts ?? null, failed: last?.failed ?? [], tail: x.status === 'fail' ? last?.tail ?? [] : [] };
  }),
});

export function testsPageApi(o: { root: string; crew?: Crew }): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  const start = o.crew ?? crew;
  let running: { selection: string; since: number; child?: ChildProcess } | null = null;
  let problem = '';
  return {
    endpoints: {
      tests: async () => {
        const runs = await callRepo(o.root, 'tests.history', {}) as TestRun[];
        const report = await callRepo(o.root, 'tests.report', {}) as TestReport;
        const suites = await callRepo(o.root, 'tests.detect', {}) as { id: string; tier: string; runner: string }[];
        return { running: running && { selection: running.selection, since: running.since }, problem, runs: runs.slice(-50).reverse().map(line), report, suites: suites.map((s) => ({ id: s.id, tier: s.tier, runner: s.runner })) };
      },
      // Runs nothing: which files the change reaches and why, as `tests select` prints.
      'tests-select': async () => {
        const r = await start(['tests', 'select', '--json'], o.root).done;
        if (r.code) throw new Error(r.err.trim() || r.out.trim() || 'the tests could not be chosen');
        const p = JSON.parse(r.out) as Plan & { estimateMs: number | null };
        return { estimateMs: p.estimateMs, notes: p.notes, suites: p.suites.map((s) => ({ id: s.id, files: s.files ?? null, held: s.held?.files ?? 0 })), skipped: p.skipped.map((s) => ({ id: s.suite.id, why: s.why })) };
      },
    },
    actions: {
      'tests-run': {
        run: (b) => {
          const selection = SELECTIONS.find((s) => s === b.selection);
          if (!selection) throw new Error(`selection is one of: ${SELECTIONS.join(', ')}`);
          if (running) throw new Error('tests are already running here');
          problem = '';
          const { child, done } = start(['tests', `--${selection}`, '--json'], o.root);
          const mine = running = { selection, since: Date.now(), ...(child ? { child } : {}) };
          void done.then((r) => {
            if (running !== mine) return;
            running = null;
            // A failed test is in the history; anything else that went wrong is said on the page.
            if (r.code > 1 || (r.code && !r.out.trim())) problem = r.err.trim() || `the tests ended with ${r.code}`;
          });
          return { said: selection === 'changed' ? 'Running the tests your change reaches.' : 'Running the tests.' };
        },
      },
      'tests-stop': {
        run: async () => {
          if (!running) throw new Error('no tests are running');
          const { child } = running;
          running = null;
          if (child?.pid) await killTree(child.pid, 1000);
          return { said: 'Stopped. Nothing of that run is recorded.' };
        },
      },
    },
  };
}
