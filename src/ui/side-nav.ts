/**
 * Tabs inside a tab, such as the projects of the Code place or the services of a project: a list down the left of what
 * they change, which scrolls when it is longer than the screen. The rows of tabs above it stay across the top. Pure:
 * the screen draws the cells and maps clicks to them.
 */
import type { Color } from './ansi.ts';
import { cell } from './format.ts';

export interface NavItem { id: string; label: string }
export interface NavCell { t: string; c: Color; /** The item a click on it opens; '' is an item too. */ id?: string }

/** How wide the list is on a page this wide, without the line beside it. */
export const navWidth = (page: number): number => (page >= 120 ? 24 : page >= 70 ? 18 : 12);
/** The line between the list and what it changes. */
export const NAV_EDGE = ' │ ';

/**
 * The rows of the list from `top`, as many as fit, with what is out of sight counted at its ends. With `follow`, the
 * open item is brought into view.
 */
export function sideNav(items: readonly NavItem[], open: string, height: number, width: number, top: number, follow = false): { cells: NavCell[]; top: number } {
  const most = Math.max(0, items.length - height), at = items.findIndex((i) => i.id === open);
  let from = Math.max(0, Math.min(most, top));
  // The first and last row may hold a count, so the open item is kept off them.
  if (follow && at >= 0 && (at < from + 1 || at > from + height - 2)) from = Math.max(0, Math.min(most, at - Math.floor(height / 2)));
  const cells = items.slice(from, from + height).map((i): NavCell => ({ t: cell(`${i.id === open ? '▌' : ' '} ${i.label}`, width), c: i.id === open ? 'green' : 'gray', id: i.id }));
  if (from > 0) cells[0] = { t: cell(`  ↑ ${from + 1} more`, width), c: 'darkgray' };
  if (from < most && cells.length > 1) cells[cells.length - 1] = { t: cell(`  ↓ ${items.length - from - height + 1} more`, width), c: 'darkgray' };
  while (cells.length < height) cells.push({ t: ' '.repeat(width), c: 'gray' });
  return { cells, top: from };
}
