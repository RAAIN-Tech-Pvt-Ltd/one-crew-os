/**
 * The objectives record: what the company works toward, in rank order, with an owner and a due day. It is written by a
 * person through `onecrew company objective` and read by the chief of staff, which reports objectives that share a rank
 * (conflicting priorities), objectives past their due day and objectives with no owner. Nothing here runs work.
 */
import { readRecord, writeJsonAtomic } from '../state.ts';
import { isDay } from '../work/model.ts';
import { companyRecord } from './home.ts';

export type ObjectiveStatus = 'active' | 'done' | 'dropped';
export interface Objective { id: string; title: string; rank: number; owner?: string; due?: string; status: ObjectiveStatus; createdAt: string; closedAt?: string }

const file = (root: string): string => companyRecord(root, 'objectives.json');
interface Record_ { version: 1; objectives: Objective[] }
const read = (root: string): Record_ => readRecord<Record_>(file(root), { version: 1, objectives: [] });
const write = (root: string, r: Record_): void => writeJsonAtomic(file(root), r);

function checkRank(rank: number): number {
  if (!Number.isInteger(rank) || rank < 1 || rank > 99) throw new Error(`a rank is a whole number from 1 (first) to 99, not '${rank}'`);
  return rank;
}
function checkDue(due: string): string {
  if (!isDay(due)) throw new Error(`a due date is a day written YYYY-MM-DD, not '${due}'`);
  return due;
}

/** Every objective, active ones first in rank order. */
export function objectives(root: string): Objective[] {
  const order = (o: Objective): number => (o.status === 'active' ? 0 : 1);
  return [...read(root).objectives].sort((a, b) => order(a) - order(b) || a.rank - b.rank || a.id.localeCompare(b.id, undefined, { numeric: true }));
}

export function addObjective(root: string, o: { title: string; rank: number; owner?: string; due?: string }): Objective {
  const title = o.title.replace(/\s+/g, ' ').trim().slice(0, 160);
  if (!title) throw new Error('an objective needs a title');
  const r = read(root);
  const n = r.objectives.reduce((m, x) => Math.max(m, Number(x.id.slice(2)) || 0), 0) + 1;
  const ob: Objective = { id: `O-${n}`, title, rank: checkRank(o.rank), status: 'active', createdAt: new Date().toISOString(), ...(o.owner?.trim() ? { owner: o.owner.trim() } : {}), ...(o.due ? { due: checkDue(o.due) } : {}) };
  r.objectives.push(ob);
  write(root, r);
  return ob;
}

/** The titles of the active objectives in rank order: what the assistants measure the work against. */
export const objectiveTitles = (root: string): string[] => objectives(root).filter((o) => o.status === 'active').map((o) => o.title);
export const hasObjectives = (root: string): boolean => read(root).objectives.length > 0;

/** Makes the active objectives this list, in this order. One that stays keeps its id, owner and due day; one left out is closed as dropped. */
export function setObjectives(root: string, titles: readonly string[]): void {
  const want = [...new Set(titles.map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean))];
  if (JSON.stringify(want) === JSON.stringify(objectiveTitles(root))) return;
  const r = read(root), at = new Date().toISOString();
  let n = r.objectives.reduce((m, x) => Math.max(m, Number(x.id.slice(2)) || 0), 0);
  for (const o of r.objectives) if (o.status === 'active' && !want.includes(o.title)) { o.status = 'dropped'; o.closedAt = at; }
  want.forEach((title, i) => {
    const had = r.objectives.find((o) => o.status === 'active' && o.title === title);
    if (had) had.rank = Math.min(99, i + 1);
    else r.objectives.push({ id: `O-${++n}`, title, rank: Math.min(99, i + 1), status: 'active', createdAt: at });
  });
  write(root, r);
}

/** Changes the rank, owner or due day of one objective, or closes it as done or dropped. `none` clears owner and due. */
export function updateObjective(root: string, id: string, c: { rank?: number; owner?: string; due?: string; status?: Exclude<ObjectiveStatus, 'active'> }): Objective {
  const r = read(root);
  const ob = r.objectives.find((x) => x.id.toLowerCase() === id.toLowerCase());
  if (!ob) throw new Error(`no objective ${id}`);
  if (c.rank !== undefined) ob.rank = checkRank(c.rank);
  if (c.owner !== undefined) { if (c.owner === 'none') delete ob.owner; else ob.owner = c.owner.trim(); }
  if (c.due !== undefined) { if (c.due === 'none') delete ob.due; else ob.due = checkDue(c.due); }
  if (c.status) { if (ob.status !== 'active') throw new Error(`${ob.id} is already ${ob.status}`); ob.status = c.status; ob.closedAt = new Date().toISOString(); }
  write(root, r);
  return ob;
}

/** What the chief of staff reports about the record: shared ranks, past due, no owner, and owners who are not active people. */
export function objectiveProblems(root: string, activePeople: string[] | null, now: number = Date.now()): { conflicts: string[]; overdue: string[]; unowned: string[]; unknownOwner: string[] } {
  const active = objectives(root).filter((o) => o.status === 'active');
  const byRank = new Map<number, Objective[]>();
  for (const o of active) byRank.set(o.rank, [...(byRank.get(o.rank) ?? []), o]);
  const today = new Date(now).toISOString().slice(0, 10);
  return {
    conflicts: [...byRank.entries()].filter(([, g]) => g.length > 1).map(([rank, g]) => `rank ${rank} is held by ${g.map((o) => `${o.id} ${o.title}`).join(' and ')}: choose which comes first`),
    overdue: active.filter((o) => o.due && today > o.due).map((o) => `${o.id} ${o.title} (due ${o.due}${o.owner ? `, owner ${o.owner}` : ''})`),
    unowned: active.filter((o) => !o.owner).map((o) => `${o.id} ${o.title} (rank ${o.rank})`),
    unknownOwner: activePeople ? active.filter((o) => o.owner && !activePeople.includes(o.owner)).map((o) => `${o.id} ${o.title}: owner ${o.owner} is not an active employee`) : [],
  };
}
