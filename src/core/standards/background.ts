/**
 * Slow checks that do not hold the work up. A background run is tied to a fingerprint of the files it checked, so a
 * result is only believed for exactly those files: change one and it is stale. The instant checks (secrets, protected
 * files, signatures) are never deferred.
 */
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { dataHome, workspacePaths } from '../paths.ts';
import { readJson, writeJsonAtomic } from '../state.ts';
import { killTree } from '../runs/tree.ts';
import { fingerprint, recordCheck } from '../work/brief.ts';
import { formatReport, runChecks } from './checks.ts';
import type { Tier } from './checks.ts';
import type { StandardsOptions } from './options.ts';
import { CATEGORIES, describeResults, lastCatalogRun, listChecks, recordCatalogRun, runCatalog, select } from './catalog.ts';
import type { Category } from './catalog.ts';

/** The tree key lives with the work map's check record, so every reader shares one rule. */
export { fingerprint } from '../work/brief.ts';

export interface BackgroundRun {
  id: string;
  tier: Tier;
  key: string;
  pid: number;
  startedAt: number;
  finishedAt?: number;
  status: 'running' | 'pass' | 'fail' | 'interrupted';
  failed: string[];
  /** The formatted report, kept so it can be shown later. */
  report?: string;
  /** The result has been told to the session. */
  told?: boolean;
}

const dir = (root: string): string => workspacePaths(root, dataHome()).dir;
const stateFile = (root: string): string => join(dir(root), 'background-checks.json');
export const logFile = (root: string): string => join(dir(root), 'background-checks.log');

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

export function lastRun(root: string): BackgroundRun | null {
  const run = readJson<BackgroundRun | null>(stateFile(root), null);
  if (run?.status === 'running' && run.pid && !alive(run.pid)) return { ...run, status: 'interrupted' };
  return run;
}

/** Seconds the previous finished run of this tier took, for saying how long to expect. */
export function usualSeconds(root: string, tier: Tier): number | null {
  const times = readJson<Record<string, number>>(join(dir(root), 'check-times.json'), {});
  return times[tier] ?? null;
}

/** Starts a run unless one for exactly these files is already going or done. */
export function startBackground(root: string, o: StandardsOptions, tier: Tier, entry: string): { run: BackgroundRun; started: boolean } {
  const key = fingerprint(root, o);
  const current = lastRun(root);
  if (current && current.key === key && current.tier === tier && current.status !== 'interrupted') return { run: current, started: false };
  mkdirSync(dir(root), { recursive: true });
  // The run being replaced would go on spending the machine for a result nobody will use; it is ended with what it started.
  if (current?.status === 'running' && current.pid && alive(current.pid)) killTree(current.pid);
  const run: BackgroundRun = { id: `${Date.now().toString(36)}`, tier, key, pid: 0, startedAt: Date.now(), status: 'running', failed: [] };
  writeJsonAtomic(stateFile(root), run);
  const log = openSync(logFile(root), 'w');
  const child = spawn(process.execPath, [entry, 'checks', 'run-job', run.id], { cwd: root, detached: true, windowsHide: true, stdio: ['ignore', log, log] });
  child.unref();
  closeSync(log);
  run.pid = child.pid ?? 0;
  writeJsonAtomic(stateFile(root), run);
  return { run, started: true };
}

/** The background process itself. A newer run replaces this one's right to record a result. */
export async function runJob(root: string, o: StandardsOptions, id: string): Promise<number> {
  const mine = readJson<BackgroundRun | null>(stateFile(root), null);
  if (!mine || mine.id !== id) return 0;
  const superseded = () => readJson<BackgroundRun | null>(stateFile(root), null)?.id !== id;
  const report = await runChecks(root, o, { tier: mine.tier, superseded });
  const text = formatReport(report);
  console.log(text);
  const now = readJson<BackgroundRun | null>(stateFile(root), null);
  if (!now || now.id !== id) return 0;
  recordCheck(root, report, o);
  writeJsonAtomic(stateFile(root), { ...now, status: report.ok ? 'pass' : 'fail', finishedAt: Date.now(), failed: report.results.filter((r) => r.status === 'fail').map((r) => r.id), report: text });
  const times = readJson<Record<string, number>>(join(dir(root), 'check-times.json'), {});
  writeJsonAtomic(join(dir(root), 'check-times.json'), { ...times, [mine.tier]: Math.round((Date.now() - now.startedAt) / 1000) });
  return report.ok ? 0 : 1;
}

export async function waitFor(root: string, timeoutMs: number): Promise<BackgroundRun | null> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const run = lastRun(root);
    if (!run || run.status !== 'running' || Date.now() > until) return run;
    await new Promise((r) => setTimeout(r, 500));
  }
}

export function describe(root: string, o: StandardsOptions, run: BackgroundRun | null): string {
  if (!run) return 'no background check has run here.';
  const stale = run.key !== fingerprint(root, o);
  const took = Math.round(((run.finishedAt ?? Date.now()) - run.startedAt) / 1000);
  if (run.status === 'running') return `${run.tier} checks are running in the background (${took}s so far).${stale ? ' Files changed since they started.' : ''}`;
  if (run.status === 'interrupted') return `the ${run.tier} checks stopped before finishing. Start them again: checks start`;
  const verdict = run.status === 'pass' ? 'passed' : `FAILED (${run.failed.join(', ')})`;
  return `${run.tier} checks ${verdict} in ${took}s.${stale ? ' Files changed since, so this is not a result for what is there now.' : ''}`;
}

export function markTold(root: string, id: string): void {
  const run = readJson<BackgroundRun | null>(stateFile(root), null);
  if (run?.id === id) writeJsonAtomic(stateFile(root), { ...run, told: true });
}

/** `onecrew checks start|status|wait|run-job` */
export async function checksCommand(root: string, o: StandardsOptions | null, args: string[], entry: string, out: (t: string) => void): Promise<number> {
  const [sub = 'status', ...rest] = args;
  if (sub === 'list' || sub === 'run') return catalogCommand(root, o, sub, rest, entry, out);
  if (!o) { out('the standards kit is not installed here: onecrew standards install'); return 2; }
  const tier = (rest.includes('--full') ? 'full' : rest.includes('--pr') ? 'pr' : 'fast') as Tier;
  if (sub === 'run-job') return runJob(root, o, rest[0] ?? '');
  if (sub === 'start') {
    const { run, started } = startBackground(root, o, tier, entry);
    const usual = usualSeconds(root, tier);
    out(started ? `${tier} checks started in the background${usual === null ? '' : ` (last time: ${usual}s)`}. Keep working; see: onecrew checks status, or wait: onecrew checks wait` : describe(root, o, run));
    return 0;
  }
  if (sub === 'status' || sub === 'wait') {
    const run = sub === 'wait' ? await waitFor(root, 60 * 60_000) : lastRun(root);
    out(describe(root, o, run));
    const catalog = lastCatalogRun(root);
    if (sub === 'status' && catalog) out(`last checks run (${new Date(catalog.at).toISOString().slice(0, 16)}Z):\n  ${describeResults(catalog.results).join('\n  ')}`);
    if (run?.status === 'fail' && run.report) out(run.report);
    if (run && run.status !== 'running') markTold(root, run.id);
    return run?.status === 'fail' || run?.status === 'interrupted' ? 1 : 0;
  }
  out('onecrew checks start [--full|--pr] | status | wait      (instant checks are never deferred)\n        checks list [project] [--category c] | run [project] [--only a,b] [--category c] [--dry-run] [--yes]');
  return 2;
}

/** `checks list` and `checks run`: every check the projects define, listed or run as a set. Needs no standards kit. */
async function catalogCommand(root: string, o: StandardsOptions | null, sub: 'list' | 'run', rest: string[], entry: string, out: (t: string) => void): Promise<number> {
  const flag = (name: string): string | undefined => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
  const category = flag('category') as Category | undefined;
  if (category && !CATEGORIES.includes(category)) { out(`category is one of ${CATEGORIES.join(', ')}`); return 2; }
  const valued = new Set(['--only', '--category']);
  const project = rest.find((a, i) => !a.startsWith('--') && !valued.has(rest[i - 1] ?? ''));
  const all = listChecks(root, { ...(category ? { category } : {}), ...(project ? { project } : {}), ...(o ? { governance: `"${process.execPath}" "${entry}" standards check` } : {}) });
  if (sub === 'list') {
    if (!all.length) { out('no checks found: nothing declared here (package.json scripts, Makefile, tests, a standards kit)'); return 0; }
    for (const c of CATEGORIES) {
      const group = all.filter((i) => i.category === c);
      if (group.length) out(`${c}\n${group.map((i) => `  ${i.id.padEnd(28)} ${i.command}${i.destructive ? '   (changes things: needs --yes)' : ''}`).join('\n')}`);
    }
    return 0;
  }
  let chosen = all;
  try { if (flag('only')) chosen = select(all, (flag('only') as string).split(',').map((s) => s.trim()).filter(Boolean)); } catch (e) { out((e as Error).message); return 2; }
  if (!chosen.length) { out('nothing to run: checks list shows what exists'); return 2; }
  const dry = rest.includes('--dry-run');
  const results = await runCatalog(chosen, { dry, yes: rest.includes('--yes'), onItem: (i) => out(`running ${i.id}: ${i.command}`) });
  if (dry) { out(chosen.map((i) => `would run  ${i.id.padEnd(28)} ${i.command}${i.destructive ? '   (needs --yes)' : ''}`).join('\n')); return 0; }
  recordCatalogRun(root, results);
  for (const line of describeResults(results)) out(line);
  for (const r of results) if (r.status === 'fail' && r.why) out(`--- ${r.id} ---\n${r.why}`);
  return results.some((r) => r.status === 'fail') ? 1 : 0;
}
