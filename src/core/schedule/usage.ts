/**
 * What the scheduled jobs ran and spent, per job: runs by outcome from the schedule's history, and spend by account from
 * the usage ledger, where a job's usage is recorded under the task `schedule:<job>`. Cost keeps its certainty: what the
 * provider reported and what was estimated are never added together, and usage with no price is counted, not guessed.
 */
import type { UsageRecord } from '../ledger/record.ts';
import type { RunRecord } from './run.ts';

export interface JobUsage {
  job: string;
  runs: number;
  passed: number;
  found: number;
  failed: number;
  timeout: number;
  waiting: number;
  runners: string[];
  accounts: string[];
  tokens: number;
  costReported: number;
  costEstimated: number;
  unpriced: number;
}

export const TASK_PREFIX = 'schedule:';

export function jobUsage(history: readonly RunRecord[], usage: readonly UsageRecord[], now: number, days: number): JobUsage[] {
  const since = now - days * 86_400_000;
  const rows = new Map<string, JobUsage>();
  const row = (job: string): JobUsage => {
    let r = rows.get(job);
    if (!r) {
      r = { job, runs: 0, passed: 0, found: 0, failed: 0, timeout: 0, waiting: 0, runners: [], accounts: [], tokens: 0, costReported: 0, costEstimated: 0, unpriced: 0 };
      rows.set(job, r);
    }
    return r;
  };
  for (const h of history) {
    if (h.startedAt < since) continue;
    const r = row(h.job);
    r.runs += 1;
    r[h.outcome] += 1;
    const runner = h.runner ?? 'local';
    if (!r.runners.includes(runner)) r.runners.push(runner);
  }
  for (const u of usage) {
    if (u.ts < since || !u.task?.startsWith(TASK_PREFIX)) continue;
    const r = row(u.task.slice(TASK_PREFIX.length));
    r.tokens += u.inputTokens + u.outputTokens;
    if (u.account && !r.accounts.includes(u.account)) r.accounts.push(u.account);
    if (u.costKind === 'reported') r.costReported += u.costUsd ?? 0;
    else if (u.costKind === 'estimated') r.costEstimated += u.costUsd ?? 0;
    else r.unpriced += 1;
  }
  return [...rows.values()].sort((a, b) => a.job.localeCompare(b.job));
}

const usd = (n: number): string => `$${n.toFixed(2)}`;

export function renderJobUsage(rows: readonly JobUsage[], days: number): string {
  if (!rows.length) return `No scheduled job ran or used an agent in the last ${days} days.`;
  const lines = rows.map((r) => [
    r.job.padEnd(24),
    `${r.runs} run${r.runs === 1 ? '' : 's'}`.padEnd(8),
    `${r.passed} passed, ${r.found} found, ${r.failed} failed, ${r.timeout} timed out, ${r.waiting} waiting`.padEnd(54),
    `${r.runners.join(', ') || '-'}`.padEnd(12),
    r.accounts.length ? `${r.tokens} tokens on ${r.accounts.join(', ')}` : 'no agent usage',
    r.accounts.length ? `· reported ${usd(r.costReported)}, estimated ${usd(r.costEstimated)}${r.unpriced ? `, ${r.unpriced} unpriced` : ''}` : '',
  ].join('  ').trimEnd());
  return [`Scheduled jobs, last ${days} days (reported and estimated cost are kept apart):`, ...lines].join('\n');
}

export interface AuditEntry {
  at: number;
  job: string;
  outcome: RunRecord['outcome'];
  runner: string;
  files: string[];
  record?: string;
  delivered?: string;
  pullRequest?: string;
  checks?: string;
  needsPerson?: string;
}

const field = (summary: readonly string[], label: string): string | undefined => summary.find((l) => l.startsWith(`${label}: `))?.slice(label.length + 2);

/** Each run in the window with what it changed and where the change went, read from the summary the run wrote; a run that wrote none (a plain check) has only its outcome. */
export function jobAudit(history: readonly RunRecord[], now: number, days: number): AuditEntry[] {
  const since = now - days * 86_400_000;
  return history.filter((h) => h.startedAt >= since).map((h) => {
    const s = h.summary ?? [];
    // The label carries the count: "Files changed (3): a, b, c".
    const files = s.find((l) => l.startsWith('Files changed ('))?.replace(/^Files changed \(\d+\):\s*/, '') ?? '';
    const record = field(s, 'Change record');
    const delivered = field(s, 'Delivered');
    const pullRequest = field(s, 'Pull request (draft)');
    const checks = field(s, 'Checks');
    const needsPerson = field(s, 'Needs a person');
    return {
      at: h.startedAt, job: h.job, outcome: h.outcome, runner: h.runner ?? 'local',
      files: files ? files.split(', ').filter(Boolean) : [],
      ...(record ? { record } : {}), ...(delivered ? { delivered } : {}), ...(pullRequest ? { pullRequest } : {}), ...(checks ? { checks } : {}), ...(needsPerson ? { needsPerson } : {}),
    };
  }).sort((a, b) => a.at - b.at);
}

export function renderJobAudit(rows: readonly AuditEntry[], days: number): string {
  if (!rows.length) return `No scheduled job ran in the last ${days} days.`;
  const lines = rows.flatMap((r) => [
    `${new Date(r.at).toISOString().slice(0, 16).replace('T', ' ')} UTC  ${r.job.padEnd(20)} ${r.outcome.padEnd(8)} on ${r.runner}`,
    ...(r.files.length ? [`    changed ${r.files.length} file(s): ${r.files.slice(0, 8).join(', ')}${r.files.length > 8 ? ', ...' : ''}`] : []),
    ...(r.pullRequest ? [`    draft pull request: ${r.pullRequest}`] : r.delivered ? [`    delivered: ${r.delivered}`] : []),
    ...(r.record ? [`    change record: ${r.record}`] : []),
    ...(r.checks && r.files.length ? [`    checks: ${r.checks}`] : []),
  ]);
  return [`Scheduled job runs, last ${days} days. Approvals asked and refused are listed by: onecrew schedule approvals and onecrew risk log.`, ...lines].join('\n');
}

/** Why a failed run failed, named from what the run itself said; a run with no known reason is `other`, never guessed. */
export const FAILURE_CAUSES = ['limit', 'timeout', 'checks-failed', 'over-budget', 'too-many-files', 'protected-file', 'secret', 'interrupted', 'other'] as const;
export type FailureCause = (typeof FAILURE_CAUSES)[number];

export function failureCause(outcome: RunRecord['outcome'], tail: readonly string[]): FailureCause | undefined {
  if (outcome !== 'failed' && outcome !== 'timeout') return undefined;
  const said = tail.join('\n');
  if (outcome === 'timeout' || /timed out|minute timeout/i.test(said)) return 'timeout';
  if (/the budget is/.test(said)) return 'over-budget';
  if (/changed \d+ files; the limit is/.test(said)) return 'too-many-files';
  if (/protected files/.test(said)) return 'protected-file';
  if (/holds a secret/.test(said)) return 'secret';
  if (/repository checks still fail|checks failed/i.test(said)) return 'checks-failed';
  if (/at its limit|at their limit/.test(said)) return 'limit';
  if (/was interrupted/.test(said)) return 'interrupted';
  return 'other';
}
