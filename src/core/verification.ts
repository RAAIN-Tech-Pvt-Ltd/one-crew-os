/**
 * The verification state of work, in five honest words, and a history that is never rewritten. The state comes only
 * from a check report: a check that did not run is named with its reason and never counted as passed, a failure
 * outweighs everything, and a passing result stops being current as soon as the working tree changes after it.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { redact } from './agentops/failures.ts';
import type { CheckResult, RunReport, Tier } from './standards/checks.ts';

export type State = 'VERIFIED' | 'PARTIALLY VERIFIED' | 'UNVERIFIED' | 'FAILED' | 'BLOCKED';
export type Category = 'type check' | 'lint' | 'format' | 'build' | 'tests' | 'security' | 'docs' | 'other';

export interface CheckLine {
  id: string;
  category: Category;
  status: 'pass' | 'fail' | 'skip' | 'blocked';
  /** Why it did not run, or the first lines of why it failed. */
  reason?: string;
  ms: number;
}

export interface Entry {
  at: string;
  session?: string;
  tier: Tier;
  state: State;
  counts: { pass: number; fail: number; skip: number; blocked: number; total: number };
  checks: CheckLine[];
  /** The end of each failing check's output, credentials removed. */
  failedOutput: string[];
  /** Identifies the working tree the checks ran on. A different key now means the result is out of date. */
  treeKey: string;
}

/** A skip that names a missing or broken thing is a blocker, not a choice to skip. */
const BLOCKER = /not installed|not found|missing|cannot|can't|could not|unavailable|no such|failed to start|timed out|permission denied|not authorized|requires?\b/i;

export function categoryOf(id: string): Category {
  const s = id.toLowerCase();
  if (/type/.test(s)) return 'type check';
  if (/lint|eslint|ruff|clippy/.test(s)) return 'lint';
  if (/format|prettier|fmt/.test(s)) return 'format';
  if (/build|compile/.test(s)) return 'build';
  if (/test|spec/.test(s)) return 'tests';
  if (/secret|security|audit|protect|vuln/.test(s)) return 'security';
  if (/docs|adr|heading|link/.test(s)) return 'docs';
  return 'other';
}

function lineOf(r: CheckResult): CheckLine {
  const text = r.details.join(' ');
  const blocked = r.status === 'skip' && BLOCKER.test(text);
  const reason = r.status === 'pass' ? undefined : redact(r.details.slice(0, 2).join(' ')).slice(0, 240) || (r.status === 'skip' ? 'no reason given' : undefined);
  return { id: r.id, category: categoryOf(r.id), status: blocked ? 'blocked' : r.status, ...(reason ? { reason } : {}), ms: r.ms };
}

/** FAILED over BLOCKED over PARTIALLY VERIFIED over VERIFIED; nothing that passed means UNVERIFIED. */
export function stateOf(lines: CheckLine[]): State {
  const n = (s: CheckLine['status']): number => lines.filter((l) => l.status === s).length;
  if (n('fail') > 0) return 'FAILED';
  if (n('pass') === 0) return n('blocked') > 0 ? 'BLOCKED' : 'UNVERIFIED';
  if (n('blocked') > 0) return 'BLOCKED';
  if (n('skip') > 0) return 'PARTIALLY VERIFIED';
  return 'VERIFIED';
}

/** A key for the working tree: the commit and a hash of every uncommitted change, untracked files included. */
export function treeKey(root: string): string {
  const git = (args: string[]): string => execFileSync('git', ['-C', root, ...args], { windowsHide: true, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  const head = git(['rev-parse', 'HEAD']).trim();
  const status = git(['status', '--porcelain=v1', '-z', '-uall']);
  const diff = git(['diff', 'HEAD', '--binary']);
  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean).map((f) => {
    try { return `${f}:${createHash('sha256').update(readFileSync(`${root}/${f}`)).digest('hex')}`; } catch { return `${f}:gone`; }
  });
  return `${head.slice(0, 12)}-${createHash('sha256').update(status).update(diff).update(untracked.join('\n')).digest('hex').slice(0, 12)}`;
}

export function entryFrom(report: RunReport, o: { session?: string; treeKey: string; now?: number }): Entry {
  const checks = report.results.map(lineOf);
  const count = (s: CheckLine['status']): number => checks.filter((c) => c.status === s).length;
  const failedOutput = report.results.filter((r) => r.status === 'fail').map((r) => `${r.id}: ${redact(r.details.slice(-6).join('\n')).slice(-1200)}`);
  return {
    at: new Date(o.now ?? Date.now()).toISOString(), ...(o.session ? { session: o.session } : {}), tier: report.tier, state: stateOf(checks),
    counts: { pass: count('pass'), fail: count('fail'), skip: count('skip'), blocked: count('blocked'), total: checks.length },
    checks, failedOutput, treeKey: o.treeKey,
  };
}

/** One line appended per run, so an earlier result can never be edited away. */
export function record(file: string, e: Entry): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(e)}\n`);
}

export function history(file: string, session?: string): Entry[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as Entry]; } catch { return []; } }).filter((e) => !session || e.session === session);
}

export interface Status {
  state: State;
  /** The working tree is not the one the latest run checked: rerun before trusting the state. */
  stale: boolean;
  latest?: Entry;
  /** States oldest to newest, so the evolution is visible. */
  evolution: { at: string; state: State; tier: Tier; stale?: boolean }[];
}

export function statusOf(entries: Entry[], currentKey: string): Status {
  const latest = entries.at(-1);
  if (!latest) return { state: 'UNVERIFIED', stale: false, evolution: [] };
  const stale = latest.treeKey !== currentKey;
  return { state: latest.state, stale, latest, evolution: entries.map((e) => ({ at: e.at, state: e.state, tier: e.tier, ...(e.treeKey !== currentKey && e === latest ? { stale: true } : {}) })) };
}

export function renderStatus(s: Status): string[] {
  if (!s.latest) return ['UNVERIFIED: no checks have been recorded. Run: onecrew verification record'];
  const l = s.latest;
  const out = [
    `${s.state}${s.stale ? ' (out of date: the files changed after this run; run it again)' : ''}`,
    `  ${l.counts.pass} passed, ${l.counts.fail} failed, ${l.counts.skip} skipped, ${l.counts.blocked} blocked of ${l.counts.total} checks (${l.tier} tier, ${l.at})`,
  ];
  for (const c of l.checks.filter((x) => x.status !== 'pass')) out.push(`  ${c.status.padEnd(7)} ${c.category.padEnd(10)} ${c.id}${c.reason ? `: ${c.reason}` : ''}`);
  const passed = l.checks.filter((x) => x.status === 'pass').map((x) => x.category);
  if (passed.length) out.push(`  passed: ${[...new Set(passed)].join(', ')}`);
  for (const f of l.failedOutput) out.push(`  failed output, ${f.split('\n').join('\n    ')}`);
  out.push('  This says only that the checks listed passed. It does not show that every feature works.');
  if (s.evolution.length > 1) out.push(`  earlier: ${s.evolution.slice(0, -1).map((e) => `${e.state} (${e.at.slice(0, 16).replace('T', ' ')})`).join(' -> ')}`);
  return out;
}

export const VERIFICATION_HELP = `onecrew verification                         the latest state: VERIFIED, PARTIALLY VERIFIED, UNVERIFIED, FAILED or BLOCKED
onecrew verification record [--tier fast|full] [--session id]   run the checks and keep the result
onecrew verification history [--session id]    every recorded run, oldest first
A check that did not run is named with its reason. Nothing is VERIFIED while a check failed, was skipped or was blocked.`;

export interface VerifyDeps {
  /** Runs the checks of a tier; the real one is the standards check engine. */
  run: (tier: Tier) => Promise<RunReport>;
  /** The key of the working tree now. */
  key: () => string;
  now?: () => number;
}

export async function verificationCommand(args: string[], file: string, deps: VerifyDeps, out: (t: string) => void): Promise<number> {
  const flag = (n: string): string | undefined => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1]; };
  const [sub = 'show'] = args;
  const session = flag('--session');
  try {
    if (sub === 'record') {
      const tier = (flag('--tier') ?? 'fast') as Tier;
      if (!['fast', 'full', 'pr'].includes(tier)) { out('--tier is fast, full or pr'); return 2; }
      const key = deps.key();
      const e = entryFrom(await deps.run(tier), { ...(session ? { session } : {}), treeKey: key, ...(deps.now ? { now: deps.now() } : {}) });
      record(file, e);
      for (const l of renderStatus(statusOf(history(file, session), key))) out(l);
      return e.state === 'FAILED' ? 1 : 0;
    }
    if (sub === 'show') { for (const l of renderStatus(statusOf(history(file, session), deps.key()))) out(l); return 0; }
    if (sub === 'history') {
      const all = history(file, session);
      if (!all.length) out('No runs recorded.');
      for (const e of all) out(`${e.at}  ${e.state.padEnd(18)} ${e.tier.padEnd(5)} ${e.counts.pass} passed, ${e.counts.fail} failed, ${e.counts.skip} skipped, ${e.counts.blocked} blocked${e.session ? `  [${e.session}]` : ''}`);
      return 0;
    }
  } catch (err) { out((err as Error).message); return 1; }
  out(VERIFICATION_HELP);
  return 2;
}
