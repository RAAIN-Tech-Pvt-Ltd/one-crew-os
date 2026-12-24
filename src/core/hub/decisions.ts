/**
 * Decisions made away from the computer (#261, route A, stage 3). A person answers an Inbox item on their phone; the
 * hub keeps the answer as pending, with the item's version, for that person alone. The person's computer or runner
 * fetches its pending decisions when it next reports, applies each through the same call the local Inbox makes
 * (`answerItem`, with its owner checks and delivery), and only if the item is unchanged since the phone saw it. It
 * tells the hub what happened, so the phone shows it.
 *
 * The hub never applies anything itself: it holds no GitHub access and no workspace.
 */
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../state.ts';
import { answerItem, storeAt, type InboxAnswer, type Where } from '../roles/service.ts';
import type { GitHubApi } from '../roles/github.ts';
import { inboxesOf, line } from './inbox.ts';

export const ACTIONS = ['approve', 'reject', 'return', 'done'] as const satisfies readonly InboxAnswer[];
export const OUTCOMES = ['applied', 'stale', 'refused', 'failed'] as const;
export type Outcome = typeof OUTCOMES[number];
const KEEP = 200;
const REASON = 200;
const NAME = /^[A-Za-z0-9][\w.-]{0,62}$/;

export interface Decision {
  id: string;
  workspace: string;
  item: string;
  /** The item's last change time when the person decided; the computer applies the decision only if it still matches. */
  version: number;
  action: InboxAnswer;
  reason?: string;
  title: string;
  at: number;
  /** The phone it came from, or `browser` for a signed-in browser. */
  from: string;
  state: 'pending' | Outcome;
  detail?: string;
  settledAt?: number;
}

interface Store { version: 1; decisions: Decision[] }
const fileFor = (home: string, employee: string): string => join(home, 'hub', 'decisions', `${employee}.json`);
const read = (home: string, employee: string): Store => ({ version: 1, decisions: readJson<Partial<Store>>(fileFor(home, employee), {}).decisions ?? [] });
const write = (home: string, employee: string, s: Store): void => { s.decisions = s.decisions.slice(-KEEP); writeJsonAtomic(fileFor(home, employee), s, 0o600); };

/**
 * Keeps one answer from the phone, after checking it against the Inbox summary the hub holds for this person: the
 * workspace and item exist, the item is open at the version the phone saw, and the answer fits the item.
 */
export function recordDecision(home: string, employee: string, input: { workspace?: unknown; item?: unknown; version?: unknown; action?: unknown; reason?: unknown }, from: string, now = Date.now()): Decision {
  if (!NAME.test(employee)) throw new Error('not an employee id');
  const action = ACTIONS.find((a) => a === input.action);
  if (!action) throw new Error(`the answer is one of ${ACTIONS.join(', ')}`);
  const summary = inboxesOf(home, employee).find((s) => s.workspace === input.workspace);
  if (!summary) throw new Error('no Inbox from that workspace');
  const it = summary.items.find((i) => i.id === input.item);
  if (!it) throw new Error('that item is not in your Inbox');
  if (it.version !== input.version) throw new Error('that item changed since you saw it; look at it again');
  if (it.status !== 'open' && it.status !== 'failed') throw new Error(`that item is already ${it.status}`);
  if (action === 'approve' && it.kind !== 'review') throw new Error('only a review item is approved');
  const reason = input.reason === undefined ? '' : line(input.reason, REASON);
  if ((action === 'reject' || action === 'return') && !reason) throw new Error(action === 'reject' ? 'say why: the reason teaches the role what not to bring back' : 'say what is wrong or missing');
  const s = read(home, employee);
  if (s.decisions.some((d) => d.state === 'pending' && d.workspace === summary.workspace && d.item === it.id)) throw new Error('you already answered that item; your computer applies it when it next reports');
  const d: Decision = { id: `d-${randomBytes(4).toString('hex')}`, workspace: summary.workspace, item: it.id, version: it.version, action, ...(reason ? { reason } : {}), title: it.title, at: now, from: line(from, 40) || 'phone', state: 'pending' };
  s.decisions.push(d);
  write(home, employee, s);
  return d;
}

/** This person's decisions, newest first; with `workspace`, only those still pending there. */
export function decisionsOf(home: string, employee: string, workspace?: string): Decision[] {
  if (!NAME.test(employee)) return [];
  const all = read(home, employee).decisions;
  return (workspace ? all.filter((d) => d.state === 'pending' && d.workspace === workspace) : all).slice().reverse();
}

/** Records what the computer did with one pending decision. A settled decision is not changed again. */
export function settleDecision(home: string, employee: string, id: unknown, outcome: unknown, detail: unknown, now = Date.now()): Decision {
  const s = read(home, employee);
  const d = s.decisions.find((x) => x.id === id);
  if (!d) throw new Error('no such decision');
  if (d.state !== 'pending') throw new Error(`that decision is already ${d.state}`);
  const o = OUTCOMES.find((x) => x === outcome);
  if (!o) throw new Error(`the outcome is one of ${OUTCOMES.join(', ')}`);
  Object.assign(d, { state: o, settledAt: now, ...(detail ? { detail: line(detail, REASON) } : {}) });
  write(home, employee, s);
  return d;
}

/**
 * The computer's side: applies each pending decision to this workspace's own Inbox, as the person who made it, only if
 * the item is still open and unchanged. Returns each decision's outcome to send back to the hub.
 */
export async function applyDecisions(w: Where, employee: string, decisions: readonly Pick<Decision, 'id' | 'item' | 'version' | 'action' | 'reason'>[], o: { api?: GitHubApi; now?: number } = {}): Promise<{ id: string; item: string; outcome: Outcome; detail: string }[]> {
  const out: { id: string; item: string; outcome: Outcome; detail: string }[] = [];
  for (const d of decisions) {
    const it = storeAt(w).items().find((i) => i.id === d.item);
    if (!it) { out.push({ id: d.id, item: d.item, outcome: 'stale', detail: 'the item is no longer in this Inbox' }); continue; }
    if (it.updatedAt !== d.version || (it.status !== 'open' && it.status !== 'failed')) { out.push({ id: d.id, item: d.item, outcome: 'stale', detail: `the item changed since you answered it (now ${it.status}); look at it again` }); continue; }
    if (!ACTIONS.includes(d.action as typeof ACTIONS[number])) { out.push({ id: d.id, item: d.item, outcome: 'refused', detail: 'not an answer this Inbox takes' }); continue; }
    try {
      const done = await answerItem(w, d.item, d.action, { ...(d.reason ? { reason: d.reason } : {}), ...(o.api ? { api: o.api } : {}), ...(o.now ? { now: o.now } : {}), as: { id: employee } });
      out.push({ id: d.id, item: d.item, outcome: done.status === 'failed' ? 'failed' : 'applied', detail: `now ${done.status}` });
    } catch (e) {
      const m = (e as Error).message;
      out.push({ id: d.id, item: d.item, outcome: m.startsWith('refused') ? 'refused' : 'failed', detail: m });
    }
  }
  return out;
}
