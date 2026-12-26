/**
 * The one layout of a screen that lists things: the list at the left, the chosen one at the right, and what can be done
 * with it in the last row, each with its key. A narrow screen puts the chosen one under the list. Pure: the deck gives
 * what is chosen and what is typed to find, and runs the command of a key or a click.
 */
import { wrapLine } from '../core/agentpane/pane.ts';
import type { Color } from './ansi.ts';
import { cut, row, type Action, type Hit, type Seg, type ViewRow } from './table.ts';

/** Something to do, and the letter that does it together with Alt. The first of an item is also Enter's. */
export interface KeyAction extends Action { key: string }
export interface Item {
  id: string;
  title: string;
  /** Said at the right end of its row, such as its state or age. */
  side?: string;
  c?: Color;
  /** What is known about it: a line each, wrapped. */
  detail: Seg[];
  /** The detail is text of a program, such as a diff: cut at the edge, not wrapped. */
  raw?: boolean;
  actions: KeyAction[];
}
export interface Group { title: string; c: Color; items: Item[] }
export interface Listing {
  /** Where things stand, in one line. */
  top: Seg;
  groups: Group[];
  /** What the screen itself offers, whatever is chosen. */
  actions: KeyAction[];
  /** Said when the list is empty: what the place is for. The first action is the one offered. */
  empty: string;
}
export interface Choice { id?: string; /** Its place in the list, so the next one is chosen when it goes. */ at: number; find: string; /** How far the detail is scrolled. */ back: number; /** The person clicked or moved to it, so the next click on it acts. */ picked?: boolean }

/** From this width the chosen one is beside the list. */
export const BESIDE_FROM = 84;

/** The items that match what is typed, in the order shown. */
export function found(l: Listing, find: string): Item[] {
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  return l.groups.flatMap((g) => g.items).filter((i) => words.every((w) => `${i.id} ${i.title} ${i.side ?? ''}`.toLowerCase().includes(w)));
}

/** The chosen item: the one named, else the one that took its place, else the first. */
export function chosen(l: Listing, c: Choice): { item?: Item; at: number } {
  const items = found(l, c.find);
  const named = items.findIndex((i) => i.id === c.id);
  const at = named >= 0 ? named : Math.max(0, Math.min(items.length - 1, c.at));
  return { item: items[at], at };
}

/** What Enter and the Alt keys do now: the chosen item's actions, then the screen's own whose letter is free. */
export function keysNow(l: Listing, c: Choice): KeyAction[] {
  const mine = chosen(l, c).item?.actions ?? [];
  return [...mine, ...l.actions.filter((a) => !mine.some((m) => m.key === a.key))];
}

const pad = (t: string, w: number): string => cut(t, w).padEnd(Math.max(0, w));

function footer(l: Listing, c: Choice, width: number): ViewRow {
  const segs: Seg[] = [], hits: Hit[] = [];
  let at = 0;
  const say = (t: string, color: Color, hit?: Omit<Hit, 'from' | 'to'>): boolean => {
    if (at + t.length > width) return false;
    segs.push({ t, c: color });
    if (hit) hits.push({ ...hit, from: at + 1, to: at + t.length });
    at += t.length;
    return true;
  };
  if (c.find) say(`Find: ${c.find}  `, 'yellow');
  for (const [i, a] of keysNow(l, c).entries()) {
    const key = i === 0 ? 'Enter' : `Alt+${a.key.toUpperCase()}`;
    if (at + key.length + a.label.length + 1 > width) break;
    const hit = { command: a.command, ...(a.run ? { run: true } : {}) };
    say(key, 'cyan', hit);
    say(` ${a.label}`, 'gray', hit);
    say('   ', 'gray');
  }
  if (!c.find && found(l, '').length > 5) say('/ find', 'darkgray');
  return row(segs, hits);
}

/** The screen's rows, exactly `height` of them, with where each click goes; `most` is how far the detail scrolls. */
export function drawListing(l: Listing, c: Choice, width: number, height: number): { rows: ViewRow[]; most: number } {
  const { item, at } = chosen(l, c);
  const beside = width >= BESIDE_FROM;
  const listed = beside ? Math.min(52, Math.floor(width * 0.45)) : width;
  const body = Math.max(3, height - 3);
  const listRows = beside ? body : Math.max(3, Math.min(Math.ceil(body * 0.55), found(l, c.find).length + l.groups.length));

  const all: { seg: Seg; pick?: string }[] = [];
  let chosenAt = 0, n = 0;
  const match = new Set(found(l, c.find));
  for (const g of l.groups) {
    const items = g.items.filter((i) => match.has(i));
    if (!items.length) continue;
    all.push({ seg: { t: `${g.title} ${items.length}`, c: g.c } });
    for (const i of items) {
      const open = n++ === at;
      if (open) chosenAt = all.length;
      const side = i.side ? ` ${cut(i.side, 18)}` : '';
      all.push({ seg: { t: `${open ? '▌' : ' '} ${pad(i.title, listed - side.length - 2)}${side}`, c: open ? 'cyan' : i.c ?? 'gray' }, pick: i.id });
    }
  }
  const from = Math.max(0, Math.min(all.length - listRows, chosenAt - Math.floor(listRows / 2)));
  const list = all.slice(from, from + listRows);

  const room = beside ? width - listed - 3 : width;
  const about: Seg[] = item ? ([{ t: item.title, c: 'cyan' }, ...item.detail] as Seg[]).flatMap((d, i): Seg[] => (item.raw && i > 0 ? [{ t: cut(d.t, room), c: d.c }] : wrapLine(d.t, room).map((r) => ({ t: r, c: d.c })))) : [];
  const detailRows = beside ? body : Math.max(0, body - listRows - 1);
  const most = Math.max(0, about.length - detailRows);
  const detail = about.slice(Math.min(most, c.back), Math.min(most, c.back) + detailRows);

  const pick = (x: { pick?: string } | undefined): Hit[] => (x?.pick ? [{ from: 1, to: listed, command: `pick:${x.pick}`, run: true }] : []);
  const rows: ViewRow[] = [row([{ t: cut(l.top.t, width), c: l.top.c }]), row([])];
  if (!all.length) {
    const says: Seg[] = c.find ? [{ t: `Nothing here matches "${c.find}". Esc shows all.`, c: 'gray' as Color }] : wrapLine(l.empty, Math.min(width, 90)).map((r) => ({ t: r, c: 'gray' as Color }));
    rows.push(...says.map((s) => row([s])));
  } else if (beside) {
    for (let i = 0; i < body; i++) rows.push(row([{ t: pad(list[i]?.seg.t ?? '', listed), c: list[i]?.seg.c ?? 'gray' }, { t: ' │ ', c: 'darkgray' }, detail[i] ?? { t: '', c: 'gray' }], pick(list[i])));
  } else {
    rows.push(...list.map((x) => row([x.seg], pick(x))), row([{ t: '─'.repeat(width), c: 'darkgray' }]), ...detail.map((d) => row([d])));
  }
  while (rows.length < height - 1) rows.push(row([]));
  return { rows: [...rows.slice(0, height - 1), footer(l, c, width)], most };
}
