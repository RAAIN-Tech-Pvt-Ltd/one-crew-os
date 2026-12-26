/**
 * The menu at the left of the terminal's screen: the seven places of the product, always in the same order, with what
 * waits in each. The web app's sidebar draws the same list. Pure: the deck draws the rows and maps clicks to them.
 */
import { PLACES, type PlaceId } from '../core/places.ts';
import type { Color } from './ansi.ts';
import { tabLabel } from './strip.ts';

/** The menu's columns, its divider included. */
export const MENU_WIDTH = 20;
/** Narrower than this the whole width goes to the page, and the places are one row above it. */
export const MENU_FROM = 100;
export const menuWidth = (columns: number): number => (columns >= MENU_FROM ? MENU_WIDTH : 0);

export interface MenuBadge { text: string; color: Color }
export interface MenuRow { id?: PlaceId; segs: { t: string; c: Color }[] }

/** The places on one row, for a screen too narrow for the menu. A badge gives way before a name does. */
export function placeBar(active: PlaceId | null, badges: Partial<Record<PlaceId, MenuBadge>>, width: number): { segs: { t: string; c: Color }[]; hits: { id: PlaceId; from: number; to: number }[] } {
  const label = (id: PlaceId, title: string, marks: boolean): string => tabLabel(marks && badges[id] ? `${title} ${badges[id].text}` : title, id === active, undefined, 1);
  const size = (marks: boolean): number => PLACES.reduce((n, p) => n + label(p.id, p.title, marks).length, 0);
  const marks = size(true) <= width;
  const segs: { t: string; c: Color }[] = [], hits: { id: PlaceId; from: number; to: number }[] = [];
  let x = 1;
  for (const p of PLACES) {
    const t = label(p.id, p.title, marks).slice(0, Math.max(0, width - x + 1));
    if (!t) break;
    hits.push({ id: p.id, from: x, to: x + t.length - 1 });
    segs.push({ t, c: p.id === active ? 'cyan' : badges[p.id]?.color === 'red' || badges[p.id]?.color === 'yellow' ? badges[p.id]!.color : 'gray' });
    x += t.length;
  }
  return { segs, hits };
}

const INNER = MENU_WIDTH - 1;

/** One row for each of `height`: the places from the top, how to reach them without a mouse at the foot. */
export function menuRows(active: PlaceId | null, badges: Partial<Record<PlaceId, MenuBadge>>, height: number): MenuRow[] {
  const edge = { t: '│', c: 'darkgray' as const };
  const plain = (text: string, c: Color = 'darkgray'): MenuRow => ({ segs: [{ t: text.slice(0, INNER).padEnd(INNER), c }, edge] });
  const foot = [plain(' Ctrl+K  search'), plain(' Alt+1-7 places'), plain(' help    commands')];
  // A blank row between the places makes each easier to click, where the screen has the room.
  const gap = height >= PLACES.length * 2 + 1 + foot.length;
  const rows: MenuRow[] = gap ? [plain('')] : [];
  for (const p of PLACES) {
    const open = p.id === active;
    const badge = badges[p.id];
    const mark = badge?.text ?? '';
    const name = ` ${open ? '▸' : ' '} ${p.title}`.padEnd(INNER - mark.length - 1);
    rows.push({ id: p.id, segs: [{ t: name, c: open ? 'cyan' : 'gray' }, { t: `${mark} `, c: badge?.color ?? 'gray' }, edge] });
    if (gap) rows.push(plain(''));
  }
  while (rows.length < height - foot.length) rows.push(plain(''));
  if (height >= rows.length + foot.length) rows.push(...foot);
  while (rows.length < height) rows.push(plain(''));
  return rows.slice(0, height);
}
