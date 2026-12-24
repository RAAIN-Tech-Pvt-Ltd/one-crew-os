import { plain, wrapFrom } from './wrap.ts';

/**
 * Scrolling back through one project's output. The lines are read when scrolling starts and held only until the view
 * follows again, so what is on screen never moves under the reader; newer lines are counted instead.
 */
export interface LogView {
  /** A command\'s answer rather than a project\'s output. */
  answer?: boolean;
  name: string;
  lines: string[];
  /** Index of the first line shown. */
  top: number;
  /** Lines that arrived since scrolling started. */
  newer: number;
  /** Columns scrolled to the right, used while lines are not wrapped. */
  x?: number;
  /** The line the last search stopped on. */
  match?: number;
}

/** A view of these lines, one page up from the end. */
export function openView(name: string, lines: string[], rows: number): LogView {
  return { name, lines, top: Math.max(0, lines.length - 2 * rows), newer: 0 };
}

/** Moves by this many lines. Null means the end was passed: follow the output again. */
export function moveView(view: LogView, by: number, rows: number): LogView | null {
  const last = Math.max(0, view.lines.length - rows);
  // An answer has no live output to return to: it stays until it is closed.
  if (by > 0 && view.top >= last) return view.answer ? view : null;
  return { ...view, top: Math.min(last, Math.max(0, view.top + by)) };
}

/** The rows to draw. Given a width, a long line continues on the next rows instead of running off the panel. */
export function showView(view: LogView, rows: number, width?: number): { status: string; lines: string[] } {
  const wrapped = width ? wrapFrom(view.lines, view.top, width, rows) : null;
  const x = view.x ?? 0;
  const cut = view.lines.slice(view.top, view.top + rows);
  const lines = wrapped ? wrapped.rows : x ? cut.map((l) => Array.from(plain(l)).slice(x).join('')) : cut;
  const count = wrapped ? wrapped.lines : lines.length;
  const newer = view.newer ? `   ${view.newer} new line(s) below` : '';
  return { status: `${view.name}: lines ${view.top + 1}-${view.top + count} of ${view.lines.length}${!wrapped && x ? `, from column ${x + 1}` : ''}${newer}   (PageDown, End follows; find <text>, F3 older, Shift+F3 newer)`, lines };
}

/** Moves sideways by this many columns, never past the start or the end of the longest line. */
export function shiftView(view: LogView, by: number): LogView {
  const longest = Math.max(0, ...view.lines.map((l) => plain(l).length));
  return { ...view, x: Math.max(0, Math.min(Math.max(0, longest - 20), (view.x ?? 0) + by)) };
}

/** Moves to the next older (-1) or newer (1) line holding the text, whatever its case. Null when there is none. */
export function findInView(view: LogView, text: string, direction: -1 | 1, rows: number): LogView | null {
  const wanted = text.toLowerCase();
  // The match found last sits on the first row, or on the last page where the view cannot scroll further.
  for (let i = (view.match ?? (direction < 0 ? view.top + rows : view.top - 1)) + direction; i >= 0 && i < view.lines.length; i += direction) {
    if (view.lines[i]!.toLowerCase().includes(wanted)) return { ...view, match: i, top: Math.min(Math.max(0, view.lines.length - rows), i) };
  }
  return null;
}
