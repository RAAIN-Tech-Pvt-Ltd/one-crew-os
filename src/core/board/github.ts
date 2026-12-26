/**
 * Reads the board and the pull requests through the user's own `gh` login, the way every other GitHub read works here:
 * no token of ours, nothing written. Four calls, each one request, so a reconcile is quick enough to run before a push.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Gh } from '../git/github.ts';
import { checkState, linkedIssues, type IssueSnapshot, type PullSnapshot, type Snapshot } from './reconcile.ts';

export interface ProjectRef { owner: string; number: number }

/** Who holds each issue's work item, from the work map in this repository. No work map means nobody. */
export function claimsOf(root: string): Map<number, string> {
  const read = (path: string): Record<string, unknown> => { try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> : {}; } catch { return {}; } };
  const dir = read(join(root, '.onecrew', 'standards.json')).workDir;
  const items = read(join(root, typeof dir === 'string' ? dir : '.todo', 'queue.json')).items as Record<string, { status?: string; key?: string; claim?: { agent?: string } }> | undefined;
  const out = new Map<number, string>();
  for (const i of Object.values(items ?? {})) {
    const n = /#(\d+)$/.exec(i.key ?? '')?.[1];
    if (n && i.status === 'in-progress' && i.claim) out.set(Number(n), i.claim.agent || 'someone');
  }
  return out;
}

/** GitHub's answers a person can act on, each with the next step on the same line. */
export const helped = (gh: Gh): Gh => (args, input) => {
  try { return gh(args, input); } catch (err) {
    const said = (err as Error).message;
    const next = /rate limit/i.test(said) ? "GitHub's limit for this hour is used up; see when it resets with: gh api rate_limit"
      : /required scopes|INSUFFICIENT_SCOPES|read:project|resource not accessible/i.test(said) ? 'your GitHub sign-in may not use projects; allow it with: gh auth refresh -s project' : '';
    throw next ? new Error(`${next} (${said.split('\n')[0]})`) : err;
  }
};
export interface BoardRead {
  snapshot: Snapshot;
  /** The Status options the project has, in the project's own order. */
  statuses: string[];
  statusField: string;
  /** True when GitHub holds more items or pull requests than were read; the report says so rather than guessing. */
  truncated: boolean;
  /** Issue number to the project item that holds it: a write needs the item, not the issue. */
  items: Map<number, string>;
}

function parse<T>(text: string, what: string): T {
  try { return JSON.parse(text) as T; } catch { throw new Error(`${what} returned output that is not JSON`); }
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** The Status field's options, in order. A project with no Status field is reported, not silently given one. */
export function readStatuses(gh: Gh, project: ProjectRef, field = 'Status'): string[] {
  const data = parse<{ fields?: { name?: unknown; type?: unknown; options?: { name?: unknown }[] }[] }>(
    gh(['project', 'field-list', String(project.number), '--owner', project.owner, '--format', 'json']),
    `gh project field-list ${project.number}`,
  );
  const f = (data.fields ?? []).find((x) => x.name === field);
  if (!f) throw new Error(`project ${project.owner}/${project.number} has no '${field}' field; set statusField in .onecrew/board.json`);
  return (f.options ?? []).map((o) => (typeof o.name === 'string' ? o.name : '')).filter(Boolean);
}

interface ItemList {
  items?: { id?: unknown; status?: unknown; labels?: unknown; content?: { number?: unknown; type?: unknown } }[];
  totalCount?: unknown;
}

interface IssueList {
  number?: unknown;
  state?: unknown;
  stateReason?: unknown;
}

interface PullList {
  number?: unknown;
  isDraft?: unknown;
  state?: unknown;
  body?: unknown;
  reviewDecision?: unknown;
  statusCheckRollup?: unknown;
}

/**
 * The whole picture in four reads. An issue that is on the project but not in this repository's issue list is assumed
 * open: the alternative is moving a closed issue, and leaving it alone is the safer error.
 */
export function readBoard(gh: Gh, project: ProjectRef, field = 'Status', known?: string[]): BoardRead {
  const statuses = known ?? readStatuses(gh, project, field);
  const items = parse<ItemList>(
    gh(['project', 'item-list', String(project.number), '--owner', project.owner, '--format', 'json', '--limit', '1000']),
    `gh project item-list ${project.number}`,
  );
  const issues = parse<IssueList[]>(
    gh(['issue', 'list', '--state', 'all', '--json', 'number,state,stateReason', '--limit', '1000']),
    'gh issue list',
  );
  const pulls = parse<PullList[]>(
    gh(['pr', 'list', '--state', 'all', '--json', 'number,isDraft,state,body,reviewDecision,statusCheckRollup', '--limit', '300']),
    'gh pr list',
  );

  const states = new Map<number, { open: boolean; stateReason: string | null }>();
  for (const i of issues) {
    if (!isNumber(i.number)) continue;
    states.set(i.number, {
      open: i.state !== 'CLOSED',
      stateReason: typeof i.stateReason === 'string' ? i.stateReason : i.state === 'CLOSED' ? null : 'OPEN',
    });
  }

  const issueSnapshots: IssueSnapshot[] = [];
  const itemIds = new Map<number, string>();
  for (const item of items.items ?? []) {
    if (item.content?.type !== 'Issue' || !isNumber(item.content.number)) continue;
    const n = item.content.number;
    const state = states.get(n);
    if (typeof item.id === 'string') itemIds.set(n, item.id);
    issueSnapshots.push({
      number: n,
      status: typeof item.status === 'string' ? item.status : null,
      open: state?.open ?? true,
      stateReason: state?.stateReason ?? null,
      labels: Array.isArray(item.labels) ? item.labels.filter((l): l is string => typeof l === 'string') : [],
    });
  }

  const pullSnapshots: PullSnapshot[] = [];
  for (const p of pulls) {
    if (!isNumber(p.number)) continue;
    const checks = checkState(p.statusCheckRollup);
    pullSnapshots.push({
      number: p.number,
      draft: p.isDraft === true,
      state: p.state === 'MERGED' ? 'MERGED' : p.state === 'CLOSED' ? 'CLOSED' : 'OPEN',
      issues: linkedIssues(typeof p.body === 'string' ? p.body : ''),
      checks: checks.state,
      failing: checks.failing,
      approved: p.reviewDecision === 'APPROVED',
    });
  }

  const total = typeof items.totalCount === 'number' ? items.totalCount : issueSnapshots.length;
  return {
    snapshot: { issues: issueSnapshots.sort((a, b) => a.number - b.number), pulls: pullSnapshots, statuses },
    statuses,
    statusField: field,
    truncated: total > (items.items ?? []).length,
    items: itemIds,
  };
}
