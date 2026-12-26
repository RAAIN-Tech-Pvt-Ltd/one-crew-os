/**
 * How the work map is kept on disk: one JSON file with one line for each item, in order. The first and last lines never
 * change, so when two branches meet git can keep the lines of both (`merge=union`) and the file is still JSON. Reading
 * it puts the two sides together: of two lines for one item the one changed last counts, and two different items that
 * were given one number while their branches were apart keep both, the later one under a new number.
 */
import { existsSync, readFileSync } from 'node:fs';
import type { Item, Queue } from './model.ts';

type Facts = Pick<Queue, 'rev' | 'updatedAt' | 'nextId' | 'sync' | 'sharedClaims'>;
type Line = { map: Facts } | Item | null;

export function queueText(q: Queue): string {
  const { version, order, items, ...map } = q;
  const lines: Line[] = [{ map }, ...order.map((id) => items[id]).filter((i): i is Item => Boolean(i))];
  return `{"version":${version},"items":[\n${lines.map((l) => `${JSON.stringify(l)},\n`).join('')}null]}\n`;
}

const numbered = (id: string): boolean => /^W-\d+$/.test(id);

export function parseQueue(text: string): Queue {
  const raw = JSON.parse(text) as { version?: unknown; items?: Line[] };
  if (raw.version !== 2 || !Array.isArray(raw.items)) throw new Error(`not a onecrew work map (version ${String(raw.version)})`);
  const maps: Facts[] = [], items: Item[] = [], late: Item[] = [];
  for (const l of raw.items) {
    if (!l) continue;
    if ('map' in l) { maps.push(l.map); continue; }
    const at = items.findIndex((i) => i.id === l.id), had = items[at];
    if (!had) items.push(l);
    // An issue or a line of a checklist is the same thing wherever it was read; an item somebody wrote is known by when.
    else if (!numbered(l.id) || had.createdAt === l.createdAt || (had.key && had.key === l.key)) { if (l.updatedAt >= had.updatedAt) items[at] = l; }
    else if (l.createdAt < had.createdAt) { items[at] = l; late.push(had); } else if (!late.some((i) => i.createdAt === l.createdAt && i.id === l.id)) late.push(l);
  }
  if (!maps.length) throw new Error('not a onecrew work map (its first line is missing)');
  const last = maps.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a));
  const q: Queue = { version: 2, ...last, rev: Math.max(...maps.map((m) => m.rev)), nextId: Math.max(...maps.map((m) => m.nextId)), order: [], items: {} };
  for (const i of [...items, ...late.map((l) => ({ ...l, id: `W-${q.nextId++}` }))]) { q.items[i.id] = i; q.order.push(i.id); }
  return q;
}

/** The work map in `path`, or null when there is none or it cannot be read; the store says which when it matters. */
export function readQueueFile(path: string): Queue | null {
  try { return existsSync(path) ? parseQueue(readFileSync(path, 'utf8')) : null; } catch { return null; }
}
