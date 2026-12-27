/**
 * Text selection on the deck's own screen. A terminal that reports the mouse to a program no longer selects by itself,
 * so the program does: drag over rows, release, and the text is on the clipboard. A selection stays in the part of the
 * screen it began in: the list beside a conversation is not part of what was said.
 */
import { displayWidth } from './ansi.ts';

/** A place in a text: `x` is the column and `y` the row, both from 1. */
export interface Point { x: number; y: number }

/** A row to select from: plain, or with what it is besides its text. */
export type TextRow = string | {
  text: string;
  /** This row carries on the one above it: what stood between them. */
  join?: string;
  /** How many columns at its start are drawn around the text; `all` when the row holds no text. */
  frame?: number | 'all';
};
const textOf = (r: TextRow): string => (typeof r === 'string' ? r : r.text);

/** A part of the screen that text is selected in, and the text it shows, which may go on past its edges. */
export interface Area {
  /** Its first column and row on screen, and its size. */
  x: number; y: number; cols: number; rows: number;
  text: readonly TextRow[];
  /** How many rows of the text are above the first one on screen. */
  top: number;
}

/** The two ends in reading order. */
function ordered(a: Point, b: Point): [Point, Point] {
  return a.y < b.y || (a.y === b.y && a.x <= b.x) ? [a, b] : [b, a];
}

/** The columns of row `y` that the selection covers, the first counted from 0 and the last not included, or null. */
export function span(y: number, a: Point, b: Point, width: number): [number, number] | null {
  const [from, to] = ordered(a, b);
  if (y < from.y || y > to.y) return null;
  const start = y === from.y ? from.x - 1 : 0;
  const end = y === to.y ? to.x : width;
  return end > start ? [Math.min(start, width), Math.min(end, width)] : null;
}

/** The characters shown in these columns. A wide character belongs to the selection when any part of it is in it. */
export function columns(text: string, from: number, to: number): string {
  let out = '', at = 0, kept = false;
  for (const ch of text) {
    const w = displayWidth(ch);
    // A mark that joins the character before it goes where that one goes.
    if (w ? at < to && at + w > from : kept) { out += ch; kept = true; } else kept = false;
    at += w;
  }
  return out;
}

/** What the selection reads as: borders and the padding at the end of a row are left out, and a wrapped line is one line. */
export function selectedText(rows: readonly TextRow[], a: Point, b: Point): string {
  const out: string[] = [];
  const [from, to] = ordered(a, b);
  for (let y = Math.max(1, from.y); y <= Math.min(rows.length, to.y); y++) {
    const row = rows[y - 1]!, text = textOf(row), more: { join?: string; frame?: number | 'all' } = typeof row === 'string' ? {} : row;
    const s = span(y, a, b, displayWidth(text));
    if (more.frame === 'all') continue;
    const piece = s ? columns(text, Math.max(s[0], more.frame ?? 0), s[1]) : '';
    // A row that is only a panel's top or bottom edge holds no text.
    if (/^(\+-*\+?|[┌└╭╰][─\s]*[┐┘╮╯]?)$/.test(piece.trim()) && piece.trim()) continue;
    const said = typeof row === 'string' ? piece.replace(/^[|│] ?/, '').replace(/\s*[|│]?\s*$/, '') : piece.trimEnd();
    if (more.join !== undefined && out.length) out[out.length - 1] += more.join + said; else out.push(said);
  }
  return out.join('\n').replace(/^\n+|\n+$/g, '');
}

/** The ends of the word (a double click) or of the row's text (a triple click) under a point, or null on blank space. */
export function around(rows: readonly TextRow[], at: Point, what: 'word' | 'line'): [Point, Point] | null {
  const row = rows[at.y - 1];
  const text = row === undefined ? '' : textOf(row);
  if (what === 'line') {
    // The whole line, also where it was wrapped to fit.
    const carries = (y: number): boolean => { const r = rows[y - 1]; return typeof r === 'object' && r.join !== undefined; };
    let first = at.y, last = at.y;
    while (first > 1 && carries(first)) first--;
    while (last < rows.length && carries(last + 1)) last++;
    const end = textOf(rows[last - 1] ?? '').trimEnd();
    return text.trim() ? [{ x: 1, y: first }, { x: Math.max(1, displayWidth(end)), y: last }] : null;
  }
  const part = /[^\s|│()[\]{}<>"'`,;]/;
  const cells = [...text].flatMap((ch) => Array.from({ length: displayWidth(ch) }, () => ch));
  const i = at.x - 1;
  if (!part.test(cells[i] ?? ' ')) return null;
  let from = i;
  let to = i;
  while (from > 0 && part.test(cells[from - 1]!)) from--;
  while (to + 1 < cells.length && part.test(cells[to + 1]!)) to++;
  return [{ x: from + 1, y: at.y }, { x: to + 1, y: at.y }];
}

const LEAST = 5;
/** The part of the screen a point is in: columns stand apart by a line of `│` drawn down at least five rows. */
export function areaAt(rows: readonly string[], at: Point): Area {
  const wide = Math.max(1, ...rows.map((r) => displayWidth(r)));
  const cells = rows.map((r) => [...r].flatMap((ch) => Array.from({ length: displayWidth(ch) }, () => ch)));
  const edge = (y: number, x: number): boolean => cells[y - 1]?.[x - 1] === '│';
  const run = (x: number): [number, number] | null => {
    if (!edge(at.y, x)) return null;
    let from = at.y, to = at.y;
    while (edge(from - 1, x)) from--;
    while (edge(to + 1, x)) to++;
    return to - from + 1 >= LEAST ? [from, to] : null;
  };
  let left = 0, right = wide + 1, first = 1, last = rows.length;
  const within = (r: [number, number]): void => { first = Math.max(first, r[0]); last = Math.min(last, r[1]); };
  for (let x = at.x; x >= 1; x--) { const r = run(x); if (r) { left = x; within(r); break; } }
  for (let x = Math.max(at.x, left) + 1; x <= wide; x++) { const r = run(x); if (r) { right = x; within(r); break; } }
  // The line has a blank column on each side.
  const x = left ? left + 2 : 1, cols = Math.max(1, (right > wide ? right : right - 1) - x);
  return { x, y: first, cols, rows: last - first + 1, top: 0, text: rows.slice(first - 1, last).map((r) => columns(r, x - 1, x - 1 + cols)) };
}

/** A point of the screen as a place in the area's text; a point outside is taken to the nearest edge. */
export function placeIn(area: Area, at: Point): Point {
  const row = at.y - area.y;
  if (row < 0) return { x: 1, y: area.top + 1 };
  if (row >= area.rows) return { x: area.cols, y: area.top + area.rows };
  return { x: Math.max(1, Math.min(area.cols, at.x - area.x + 1)), y: area.top + row + 1 };
}

/** A painted row with these columns of it reversed; its own colors stay. */
export function reversed(painted: string, from: number, to: number): string {
  let out = '', at = 0, on = false;
  for (const part of painted.split(/(\u001b\[[\d;?]*[ -/]*[@-~])/)) {
    // A color that starts or ends inside the selection would end it.
    if (part.startsWith('\u001b[')) { out += on ? `${part}\u001b[7m` : part; continue; }
    for (const ch of part) {
      const w = displayWidth(ch), inside: boolean = w ? at < to && at + w > from : on;
      if (inside !== on) { out += inside ? '\u001b[7m' : '\u001b[27m'; on = inside; }
      out += ch;
      at += w;
    }
  }
  return on ? `${out}\u001b[27m` : out;
}

/** The terminal's own clipboard request (OSC 52). Terminals that do not support it ignore it. */
export const osc52 = (text: string): string => `\u001b]52;c;${Buffer.from(text, 'utf8').toString('base64')}\u0007`;
