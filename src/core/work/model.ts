/**
 * Session continuity: an ordered map of the work, who holds each item, and what the last session left behind, stored
 * as plain files in the repository (default `.todo/`) so a new session, another developer or another machine picks
 * up without being told anything.
 */
export type Status = 'todo' | 'in-progress' | 'blocked' | 'review' | 'done' | 'dropped';

export const STATUSES: Status[] = ['todo', 'in-progress', 'blocked', 'review', 'done', 'dropped'];
export const OPEN: Status[] = ['todo', 'in-progress', 'blocked', 'review'];

/** A real calendar day written YYYY-MM-DD. */
export function isDay(text: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  return !!m && new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toISOString().slice(0, 10) === text;
}

/** Open and past its due day: the day after the due day has started, in UTC. */
export const isOverdue = (i: Pick<Item, 'due' | 'status'>, now: number = Date.now()): boolean =>
  !!i.due && OPEN.includes(i.status) && new Date(now).toISOString().slice(0, 10) > i.due;


export interface Claim {
  session: string;
  /** Who is working: `claude-code`, `human`, ... Informational. */
  agent: string;
  at: number;
  /** Refreshed by notes and handoffs, to show how long a task has been quiet. A claim never expires. */
  heartbeat: number;
}

export interface Item {
  id: string;
  title: string;
  status: Status;
  /** 0 is most urgent, 3 least. */
  priority: number;
  source: 'github' | 'markdown' | 'manual';
  /** A link a person can open (the issue URL). Never the issue text. */
  ref?: string;
  /** Stable external identity, used to merge on sync: `github:owner/repo#12`. */
  key?: string;
  dependsOn: string[];
  labels: string[];
  milestone?: string;
  /** The day it is due, YYYY-MM-DD, set by a person. Overdue means not done after that day. */
  due?: string;
  claim?: Claim;
  /** This item's claim is still on the shared repository, and is freed there with it. */
  shared?: boolean;
  blockedReason?: string;
  branch?: string;
  /** The pull request that does it, linked by a person: its number and address, never its text. */
  pull?: { number: number; url: string };
  createdAt: number;
  updatedAt: number;
  doneAt?: number;
  /** What the task list file and the GitHub issue last agreed with this item, to see which side changed. */
  file?: { title: string; done: boolean };
  gh?: { title: string; done: boolean };
  /** The person said this one gets no GitHub issue. */
  localOnly?: boolean;
  /** Automatic routing may use only a local model for this item: its work does not leave this machine. */
  sensitive?: boolean;
  /** What proved it done: the checks that ran, never an agent's say-so. */
  evidence?: { checks: 'pass' | 'fail' | 'skipped'; at: number; summary: string; forced?: string };
}

export interface SyncState {
  source: 'github';
  repo: string;
  at: number;
  labels?: string[];
  assignee?: string;
  /** The person agreed to this computer writing to the repository's issues. */
  writes?: boolean;
}

export interface Queue {
  version: 2;
  /** Bumped on every write; a writer that loaded an older rev refuses to overwrite. */
  rev: number;
  updatedAt: number;
  nextId: number;
  /** The explicit sequence. Dependencies are respected when choosing what is next; order is the tie-breaker. */
  order: string[];
  items: Record<string, Item>;
  sync?: SyncState;
  /** Claims are also taken on the repository's origin, so two computers cannot start one item. */
  sharedClaims?: boolean;
}

export type JournalKind = 'sync' | 'add' | 'start' | 'note' | 'block' | 'unblock' | 'done' | 'drop' | 'handoff' | 'release' | 'move' | 'review' | 'import' | 'sensitive' | 'due' | 'link' | 'claims';

export interface JournalEntry {
  at: number;
  session: string;
  kind: JournalKind;
  item?: string;
  text?: string;
  /** Hash of the entry before it, or of each side's last entry after a merge: an edited or removed line breaks the chain and `verify` says so. */
  prev: string | string[];
  hash: string;
}

export interface Handoff {
  at: number;
  session: string;
  agent: string;
  item?: string;
  /** The narrative, written by the session. Labeled as such wherever it is shown. */
  summary: string;
  next: string[];
  blockers: string[];
  decisions: string[];
  /** Measured when the handoff was written, not claimed. */
  facts: { branch: string; head: string; ahead: number; behind: number; dirty: string[]; lastChecks: string };
}

export function emptyQueue(now: number): Queue {
  return { version: 2, rev: 0, updatedAt: now, nextId: 1, order: [], items: {} };
}

/** Text from an outside source (an issue title) made safe to show to a person or an agent. */
export function clean(text: string, max = 160): string {
  // eslint-disable-next-line no-control-regex
  const flat = String(text).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
}
