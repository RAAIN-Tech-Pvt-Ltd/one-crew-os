/**
 * The order the person gave each row of tabs, by drag or `tab move`. Home, each Overview and the buttons on a row are
 * locked: they keep their places, and the other tabs are arranged around them.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataHome } from '../core/paths.ts';
import { writeJsonAtomic } from '../core/state.ts';

/** Ids in their saved order, by row: `top`, `projects`, `agents`, a tab with sections, or `services:<project>`. */
export type TabOrder = Record<string, string[]>;

const file = (home: string): string => join(home, 'tabs.json');

export function readOrder(home: string = dataHome()): TabOrder {
  let text: string;
  try { text = readFileSync(file(home), 'utf8'); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
  return JSON.parse(text) as TabOrder;
}

export const saveOrder = (order: TabOrder, home: string = dataHome()): void => writeJsonAtomic(file(home), order);

/** The tabs in the saved order; one never moved stays after those that were, in its usual order. */
export function arrange<T>(tabs: readonly T[], id: (tab: T) => string, saved: readonly string[] = [], locked: (id: string) => boolean = () => false): T[] {
  const rank = (tab: T): number => { const at = saved.indexOf(id(tab)); return at < 0 ? saved.length : at; };
  const free = tabs.filter((t) => !locked(id(t))).sort((a, b) => rank(a) - rank(b));
  let next = 0;
  return tabs.map((t) => (locked(id(t)) ? t : free[next++]!));
}

export type Place = 'left' | 'right' | 'first' | 'last' | number;

/**
 * The row's saved order after `moving` goes to `to`, or null where nothing moves. `ids` are the movable tabs on show; a
 * number counts them from 1. Tabs not on show now, such as a project not started, keep their saved places.
 */
export function moved(ids: readonly string[], moving: string, to: Place, saved: readonly string[] = []): string[] | null {
  const from = ids.indexOf(moving);
  if (from < 0) return null;
  const wanted = to === 'left' ? from - 1 : to === 'right' ? from + 1 : to === 'first' ? 0 : to === 'last' ? ids.length - 1 : to - 1;
  const at = Math.max(0, Math.min(ids.length - 1, wanted));
  if (at === from) return null;
  const shown = ids.filter((x) => x !== moving);
  shown.splice(at, 0, moving);
  let next = 0;
  const kept = saved.map((x) => (ids.includes(x) ? shown[next++]! : x));
  return [...kept, ...shown.slice(next)];
}
