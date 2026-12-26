/**
 * Drift: what the board says against what the pull requests and checks say. Pure, so it is tested from fixtures and the
 * same answer is given twice; writing a move is a later step and a different command.
 */
import { rankOf, statusNamed, type BoardConfig, type Role } from './model.ts';

export type CheckState = 'pass' | 'fail' | 'pending' | 'none';

export interface IssueSnapshot {
  number: number;
  /** The Status option it sits in, or null when the project has no field value for it. */
  status: string | null;
  open: boolean;
  /** `COMPLETED`, `NOT_PLANNED`, `REOPENED`, or null when GitHub did not say. */
  stateReason: string | null;
  labels: string[];
}

export interface PullSnapshot {
  number: number;
  draft: boolean;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  /** Issues the pull request names in its body as the work it does. */
  issues: number[];
  checks: CheckState;
  /** The names of the failing checks, for the report. */
  failing: string[];
  approved: boolean;
}

export interface Snapshot {
  issues: IssueSnapshot[];
  pulls: PullSnapshot[];
  /** The Status options the project really has, once they have been read; null when the caller did not read them. */
  statuses: string[] | null;
  /** Issues whose work item someone holds, with who: from this computer's work map. */
  claims?: ReadonlyMap<number, string>;
}

export type Event = 'claimed' | 'qa-passed' | 'released' | 'merged' | 'checks-failed' | 'checks-passed' | 'pull-request' | 'closed' | 'by-hand';

export interface Drift {
  issue: number;
  from: string;
  to: string;
  event: Event;
  /** One sentence a person can check against the pull request. */
  why: string;
  addLabels: string[];
  removeLabels: string[];
}

export interface Report {
  moves: Drift[];
  /** Statuses this mapping does not know: those issues are never moved, and are counted rather than hidden. */
  unmapped: { status: string; count: number }[];
  /** Closed issues whose state GitHub did not report; they are left alone. */
  unknownState: number[];
}

/** `Closes #12, fixes #34` and `Refs: #56`: the issues a pull request says it belongs to. */
export function linkedIssues(text: string): number[] {
  const out = new Set<number>();
  const re = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?|part\s+of)\b[^\n]{0,40}?#(\d+)/gi;
  for (const m of text.matchAll(re)) out.add(Number(m[1]));
  return [...out];
}

const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE', 'ERROR']);
const PENDING = new Set(['QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED', 'PENDING', 'EXPECTED']);

/** The aggregate of a pull request's `statusCheckRollup`, and the checks that failed by name. */
export function checkState(rollup: unknown): { state: CheckState; failing: string[] } {
  if (!Array.isArray(rollup) || rollup.length === 0) return { state: 'none', failing: [] };
  let pending = false;
  const failing: string[] = [];
  for (const raw of rollup) {
    const c = raw as { name?: unknown; context?: unknown; status?: unknown; conclusion?: unknown; state?: unknown };
    const name = typeof c.name === 'string' ? c.name : typeof c.context === 'string' ? c.context : 'check';
    const outcome = typeof c.conclusion === 'string' ? c.conclusion : typeof c.state === 'string' ? c.state : '';
    const phase = typeof c.status === 'string' ? c.status : '';
    if (FAILED.has(outcome.toUpperCase())) { failing.push(name); continue; }
    if (PENDING.has(outcome.toUpperCase()) || PENDING.has(phase.toUpperCase())) pending = true;
  }
  if (failing.length) return { state: 'fail', failing };
  return { state: pending ? 'pending' : 'pass', failing: [] };
}

/**
 * What proves a state, for a move an agent makes by hand: nothing moves on an agent's word alone. Returns what is
 * missing, or null when the evidence is there.
 */
export function missingEvidence(snapshot: Snapshot, issue: IssueSnapshot, role: Role | undefined): string | null {
  const pulls = snapshot.pulls.filter((p) => p.issues.includes(issue.number) && p.state !== 'CLOSED');
  const open = pulls.filter((p) => p.state === 'OPEN' && !p.draft);
  switch (role) {
    case 'inProgress': return snapshot.claims?.has(issue.number) ? null : 'a started work item for this issue (onecrew work start)';
    case 'prReview': return open.length ? null : 'an open pull request that names the issue and is not a draft';
    case 'rework': return open.some((p) => p.checks === 'fail') ? null : 'a failed check on its pull request';
    case 'readyForQA': return pulls.some((p) => p.state === 'MERGED') || open.some((p) => p.checks === 'pass' && p.approved) ? null : 'a merged pull request, or one whose checks pass and whose review approved it';
    default: return 'a person, who makes this move';
  }
}

/**
 * The moves the board is missing. A move is only ever to a later status in the configured order, so an issue that is
 * already at or past the target is left alone and a person's own move is never undone.
 */
export function drift(snapshot: Snapshot, config: BoardConfig): Report {
  const moves: Drift[] = [];
  const unmappedCounts = new Map<string, number>();
  const unknownState: number[] = [];
  const nameOf = (role: Role): string | undefined => statusNamed(config, role);
  const rankOfRole = (role: Role): number | undefined => {
    const name = nameOf(role);
    return name === undefined ? undefined : rankOf(config, name);
  };
  const rework = nameOf('rework');
  const readyForQA = rankOfRole('readyForQA');
  const prReview = rankOfRole('prReview');
  const inProgress = rankOfRole('inProgress');
  const passed = rankOfRole('readyForStaging');

  const byIssue = new Map<number, PullSnapshot[]>();
  for (const pr of snapshot.pulls) {
    for (const n of pr.issues) {
      const list = byIssue.get(n) ?? [];
      list.push(pr);
      byIssue.set(n, list);
    }
  }

  for (const issue of snapshot.issues) {
    if (!issue.open) {
      if (issue.stateReason === null) { unknownState.push(issue.number); continue; }
      const dropped = nameOf('dropped');
      if (issue.stateReason !== 'NOT_PLANNED' || !dropped || !issue.status) continue;
      const here = rankOf(config, issue.status);
      const there = rankOf(config, dropped);
      if (here === undefined) { unmappedCounts.set(issue.status, (unmappedCounts.get(issue.status) ?? 0) + 1); continue; }
      if (there !== undefined && there > here) {
        moves.push({ issue: issue.number, from: issue.status, to: dropped, event: 'closed', why: 'closed as not planned', addLabels: [], removeLabels: [] });
      }
      continue;
    }

    const here = issue.status ? rankOf(config, issue.status) : undefined;
    if (!issue.status || here === undefined) {
      const s = issue.status ?? 'no status';
      unmappedCounts.set(s, (unmappedCounts.get(s) ?? 0) + 1);
      continue;
    }

    const pulls = (byIssue.get(issue.number) ?? []).filter((p) => p.state !== 'CLOSED');
    const merged = pulls.find((p) => p.state === 'MERGED');
    const open = pulls.filter((p) => p.state === 'OPEN' && !p.draft);
    const failed = open.find((p) => p.checks === 'fail');
    const green = open.find((p) => p.checks === 'pass' && p.approved);
    const ready = open[0];

    const push = (role: Role, event: Event, why: string, labels: string[] = []): void => {
      const name = nameOf(role);
      if (!name || name === issue.status) return;
      moves.push({
        issue: issue.number, from: issue.status ?? '', to: name, event, why,
        addLabels: labels,
        removeLabels: name === nameOf('readyForQA') && issue.labels.includes(config.labels.rework) ? [config.labels.rework] : [],
      });
    };

    if (passed !== undefined && readyForQA !== undefined && here >= readyForQA && here < passed && issue.labels.some((l) => l.toLowerCase() === config.labels.qaPassed.toLowerCase())) {
      push('readyForStaging', 'qa-passed', `it carries the ${config.labels.qaPassed} label`);
      continue;
    }
    if (merged && readyForQA !== undefined && here < readyForQA) {
      push('readyForQA', 'merged', `pull request #${merged.number} merged`);
      continue;
    }
    if (failed && rework && readyForQA !== undefined && here < readyForQA) {
      const names = failed.failing.slice(0, 3).join(', ');
      push('rework', 'checks-failed', `checks failed on pull request #${failed.number}${names ? `: ${names}` : ''}`, [config.labels.rework]);
      continue;
    }
    if (green && readyForQA !== undefined && here < readyForQA) {
      push('readyForQA', 'checks-passed', `checks pass and the review approved on pull request #${green.number}`);
      continue;
    }
    if (ready && prReview !== undefined && here < prReview) {
      push('prReview', 'pull-request', `pull request #${ready.number} is ready for review`);
      continue;
    }
    const holder = snapshot.claims?.get(issue.number);
    if (holder && inProgress !== undefined && here < inProgress) push('inProgress', 'claimed', `${holder} started its work item`);
  }

  const unmapped = [...unmappedCounts.entries()].map(([status, count]) => ({ status, count })).sort((a, b) => b.count - a.count);
  return { moves: moves.sort((a, b) => a.issue - b.issue), unmapped, unknownState };
}
