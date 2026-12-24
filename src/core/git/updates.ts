/**
 * What changed on the person's pull requests since they last looked: a review, a check that finished, new comments,
 * and pull requests that started waiting for their review. Nothing polls: the command reads GitHub when it is run and
 * keeps what it saw in `pr-seen.json` with this workspace's records on this machine (not in the repository: what one
 * person has seen is theirs), so the next run shows only what is new.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Gh } from './github.ts';
import { workspacePaths } from '../paths.ts';

export interface SeenPr {
  title: string;
  /** Review author to the state of their latest review and when it was given. */
  reviews: Record<string, { state: string; at: string }>;
  /** Finished checks only, by name to their result: a running check is not news yet. */
  checks: Record<string, 'pass' | 'fail'>;
  /** When the newest comment was written. */
  commentAt: string;
  /** True when it waits for this person's review rather than being theirs. */
  forReview: boolean;
}

export interface Seen { at: string; prs: Record<string, SeenPr> }

export type UpdateKind = 'review' | 'check-failed' | 'checks-passed' | 'comments' | 'review-requested' | 'closed';

export interface Update { number: number; title: string; kind: UpdateKind; text: string; url: string }

interface Raw {
  number?: unknown;
  title?: unknown;
  url?: unknown;
  latestReviews?: { author?: { login?: unknown }; state?: unknown; submittedAt?: unknown }[];
  statusCheckRollup?: { name?: unknown; context?: unknown; conclusion?: unknown; state?: unknown; status?: unknown }[];
  comments?: { author?: { login?: unknown }; createdAt?: unknown }[];
}

const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR']);
const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const s = (v: unknown): string => (typeof v === 'string' ? v : '');
const oneLine = (t: string): string => t.replace(/\s+/g, ' ').trim().slice(0, 120);

const REVIEW_WORDS: Record<string, string> = {
  APPROVED: 'approved it',
  CHANGES_REQUESTED: 'asked for changes',
  COMMENTED: 'left a review comment',
  DISMISSED: 'had their review dismissed',
};

/** One pull request as the command keeps it, from `gh pr list --json`. */
export function snapshotOf(raw: Raw, forReview: boolean): SeenPr {
  const reviews: SeenPr['reviews'] = {};
  for (const r of raw.latestReviews ?? []) {
    const who = s(r.author?.login);
    if (who) reviews[who] = { state: s(r.state), at: s(r.submittedAt) };
  }
  const checks: SeenPr['checks'] = {};
  for (const c of raw.statusCheckRollup ?? []) {
    const name = s(c.name) || s(c.context);
    const outcome = (s(c.conclusion) || s(c.state)).toUpperCase();
    if (!name) continue;
    if (FAILED.has(outcome)) checks[name] = 'fail';
    else if (PASSED.has(outcome)) checks[name] = 'pass';
  }
  const commentAt = (raw.comments ?? []).map((c) => s(c.createdAt)).sort().at(-1) ?? '';
  return { title: oneLine(s(raw.title)), reviews, checks, commentAt, forReview };
}

/** What is new in `now` against `before`. The first run has nothing to compare against, so it reports the current state once. */
export function diffUpdates(before: Seen | null, now: Record<string, SeenPr>, raws: Map<number, Raw>, me: string): Update[] {
  const out: Update[] = [];
  for (const [key, pr] of Object.entries(now)) {
    const number = Number(key);
    const url = s(raws.get(number)?.url);
    const old = before?.prs[key];
    const push = (kind: UpdateKind, text: string): void => { out.push({ number, title: pr.title, kind, text, url }); };

    if (pr.forReview && !old?.forReview) push('review-requested', 'waits for your review');

    for (const [who, r] of Object.entries(pr.reviews)) {
      if (who === me) continue;
      const was = old?.reviews[who];
      if (was && was.at === r.at) continue;
      push('review', `${who} ${REVIEW_WORDS[r.state] ?? `reviewed it (${r.state.toLowerCase()})`}`);
    }

    const failed = Object.entries(pr.checks).filter(([name, v]) => v === 'fail' && old?.checks[name] !== 'fail').map(([name]) => name);
    if (failed.length) push('check-failed', `check${failed.length === 1 ? '' : 's'} failed: ${failed.join(', ')}`);
    const all = Object.values(pr.checks);
    const allPass = all.length > 0 && all.every((v) => v === 'pass');
    const wasAllPass = old ? Object.values(old.checks).length > 0 && Object.values(old.checks).every((v) => v === 'pass') && Object.keys(old.checks).length === all.length : false;
    if (allPass && !wasAllPass) push('checks-passed', `all ${all.length} check${all.length === 1 ? '' : 's'} passed`);

    const raw = raws.get(number);
    const since = old?.commentAt ?? '';
    const fresh = (raw?.comments ?? []).filter((c) => s(c.createdAt) > since && s(c.author?.login) !== me);
    if (old && fresh.length) {
      const people = [...new Set(fresh.map((c) => s(c.author?.login) || 'someone'))];
      push('comments', `${fresh.length} new comment${fresh.length === 1 ? '' : 's'} from ${people.join(', ')}`);
    }
  }
  for (const [key, old] of Object.entries(before?.prs ?? {})) {
    if (!now[key]) out.push({ number: Number(key), title: old.title, kind: 'closed', text: old.forReview ? 'no longer waits for your review' : 'merged or closed', url: '' });
  }
  return out.sort((a, b) => a.number - b.number);
}

const FIELDS = 'number,title,url,latestReviews,statusCheckRollup,comments';

export function seenFile(root: string): string { return join(workspacePaths(root).dir, 'pr-seen.json'); }

export function readSeen(root: string): Seen | null {
  const file = seenFile(root);
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as Seen;
    return data && typeof data.prs === 'object' ? data : null;
  } catch { return null; }
}

/**
 * Reads the person's open pull requests and the ones waiting for their review, reports what is new, and, unless
 * `peek`, remembers what it saw. `me` is the person's login, so their own reviews and comments are not news to them.
 * `first` is true when there was nothing to compare against.
 */
export function prUpdates(gh: Gh, root: string, me: string, opts: { peek?: boolean; now?: string } = {}): { updates: Update[]; first: boolean; since: string | null } {
  const list = (filter: string[]): Raw[] => JSON.parse(gh(['pr', 'list', '--state', 'open', ...filter, '--limit', '50', '--json', FIELDS])) as Raw[];
  const mine = list(['--author', '@me']);
  const review = list(['--search', 'review-requested:@me']);
  const now: Record<string, SeenPr> = {};
  const raws = new Map<number, Raw>();
  for (const [rows, forReview] of [[mine, false], [review, true]] as const) {
    for (const raw of rows) {
      if (typeof raw.number !== 'number') continue;
      raws.set(raw.number, raw);
      now[String(raw.number)] = snapshotOf(raw, forReview);
    }
  }
  const before = readSeen(root);
  const updates = diffUpdates(before, now, raws, me);
  if (!opts.peek) {
    const file = seenFile(root);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ at: opts.now ?? new Date().toISOString(), prs: now } satisfies Seen, null, 2)}\n`);
  }
  return { updates, first: before === null, since: before?.at ?? null };
}
