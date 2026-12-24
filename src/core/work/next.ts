import type { Item, Queue } from './model.ts';
import { orderedWithDeps, unmetDeps } from './store.ts';

export interface Recommendation {
  item: Item | null;
  why: string[];
  alternatives: Item[];
  waiting: { item: Item; on: string[] }[];
  warnings: string[];
}

/**
 * What to do next, deterministically, so any session given the same files gives the same answer:
 *  1. an item this session already holds;
 *  2. an in-progress item nobody holds (someone stopped mid-way: resume it);
 *  3. otherwise the first todo in order whose dependencies are done and that nobody live holds.
 * Blocked items and items waiting on unfinished dependencies are listed, never recommended.
 */
export function recommend(q: Queue, session: string): Recommendation {
  const { order, cycles } = orderedWithDeps(q);
  const warnings: string[] = cycles.map((c) => `dependency cycle: ${c.join(' -> ')}`);
  const waiting: Recommendation['waiting'] = [];
  const ready: Item[] = [];
  for (const id of order) {
    const item = q.items[id];
    if (!item || item.status === 'done' || item.status === 'dropped') continue;
    if (item.status === 'blocked') { waiting.push({ item, on: [item.blockedReason ?? 'blocked'] }); continue; }
    const unmet = unmetDeps(q, item);
    if (unmet.length) { waiting.push({ item, on: unmet }); continue; }
    if (item.claim && item.claim.session !== session) continue;
    ready.push(item);
  }
  const mine = ready.find((i) => i.claim?.session === session);
  if (mine) return { item: mine, why: ['you already hold it; carry on'], alternatives: ready.filter((i) => i !== mine).slice(0, 2), waiting, warnings };
  const resume = ready.find((i) => i.status === 'in-progress' || i.status === 'review');
  if (resume) {
    const stale = 'it has no owner';
    return { item: resume, why: [`${resume.status}, and ${stale}: pick it up where it stopped (read the handoff first)`], alternatives: ready.filter((i) => i !== resume).slice(0, 2), waiting, warnings };
  }
  const first = ready.find((i) => i.status === 'todo');
  if (!first) {
    return { item: null, why: [waiting.length ? 'everything open is blocked or waiting on something else' : 'nothing is open'], alternatives: [], waiting, warnings };
  }
  const why = [`first ready item in order (P${first.priority})`];
  const unlocks = Object.values(q.items).filter((i) => i.status !== 'done' && i.status !== 'dropped' && i.dependsOn.includes(first.id));
  if (unlocks.length) why.push(`unblocks ${unlocks.slice(0, 3).map((i) => i.id).join(', ')}`);
  return { item: first, why, alternatives: ready.filter((i) => i !== first).slice(0, 2), waiting, warnings };
}
