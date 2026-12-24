/**
 * The one layout every tab and sub-tab uses: a summary line with the screen's buttons, then columns under their
 * headings, with each row's actions at its right. Pure: a row says what is drawn and where a click on it goes.
 */
import type { Color } from './ansi.ts';

export interface Seg { t: string; c: Color }

/** Something clickable in a row: columns from and to, counted from 1. `run` runs it at once; without it the command is
 * put in the input for the person to read, edit and run. */
export interface Hit { from: number; to: number; command: string; run?: boolean }

export interface ViewRow {
  text: string;
  /** The colour of a row drawn in one piece. */
  color: Color;
  segs: Seg[];
  hits: Hit[];
  /** Where a click anywhere else on the row goes. */
  command?: string;
}

export interface Action { label: string; command: string; run?: boolean }

export interface Column {
  head: string;
  /** Its width; the one column without a width takes what is left. */
  width?: number;
}

export interface TableRow { cells: (string | Seg)[]; actions?: Action[]; command?: string; color?: Color }

const GAP = 2;
const INDENT = 2;

export const cut = (t: string, w: number): string => (t.length > w ? `${t.slice(0, Math.max(0, w - 1))}…` : t);
const fit = (t: string, w: number): string => cut(t, w).padEnd(w);

export function row(segs: Seg[], hits: Hit[] = [], command?: string): ViewRow {
  const text = segs.map((s) => s.t).join('').trimEnd();
  return { text, color: segs.find((s) => s.t.trim())?.c ?? 'gray', segs, hits, ...(command ? { command } : {}) };
}

export const line = (text: string, color: Color, width: number, command?: string): ViewRow => row([{ t: cut(text, width), c: color }], [], command);
export const blank = (): ViewRow => row([{ t: '', c: 'gray' }]);
export const heading = (text: string, width: number): ViewRow => line(text, 'cyan', width);

/** A summary on the left and the screen's buttons on the right; the buttons go below it where both do not fit. */
export function summary(text: string, color: Color, buttons: readonly Action[], width: number): ViewRow[] {
  const labels = buttons.map((b) => `[ ${b.label} ]`);
  const room = labels.join(' ').length;
  const beside = text.length + GAP + room <= width;
  const place = (start: number) => {
    let at = start;
    const segs: Seg[] = [];
    const hits: Hit[] = [];
    for (const [i, b] of buttons.entries()) {
      const label = labels[i]!;
      if (at + label.length > width) break;
      hits.push({ from: at + 1, to: at + label.length, command: b.command, ...(b.run ? { run: true } : {}) });
      segs.push({ t: label, c: 'cyan' }, { t: ' ', c: 'gray' });
      at += label.length + 1;
    }
    return { segs, hits };
  };
  if (!buttons.length) return [line(text, color, width)];
  if (beside) {
    const pad = width - text.length - room;
    const right = place(text.length + pad);
    return [row([{ t: text, c: color }, { t: ' '.repeat(pad), c: 'gray' }, ...right.segs], right.hits)];
  }
  const under = place(INDENT);
  return [line(text, color, width), row([{ t: ' '.repeat(INDENT), c: 'gray' }, ...under.segs], under.hits)];
}

const actionsWidth = (actions: readonly Action[]): number => actions.reduce((n, a) => n + a.label.length + GAP, -GAP);

/** Headings, then one row each. Columns that cannot fit are dropped from the right, never the flexible one. */
export function table(columns: readonly Column[], rows: readonly TableRow[], width: number): ViewRow[] {
  const acts = Math.max(0, ...rows.map((r) => actionsWidth(r.actions ?? [])), rows.some((r) => r.actions?.length) ? 'ACTIONS'.length : 0);
  const flex = columns.findIndex((c) => c.width === undefined);
  let shown = columns.map((_, i) => i);
  const fixed = () => shown.reduce((n, i) => n + (i === flex ? 0 : columns[i]!.width! + GAP), 0);
  const rest = () => width - INDENT - fixed() - (acts ? acts + GAP : 0);
  while (rest() < 10 && shown.length > 2) {
    const drop = [...shown].reverse().find((i) => i !== flex && i !== shown[0]);
    if (drop === undefined) break;
    shown = shown.filter((i) => i !== drop);
  }
  const widths = new Map(shown.map((i) => [i, i === flex ? Math.max(6, rest()) : columns[i]!.width!]));
  const cells = (values: readonly (string | Seg)[], plain: Color): Seg[] => [{ t: ' '.repeat(INDENT), c: 'gray' }, ...shown.flatMap((i): Seg[] => {
    const v = values[i] ?? '';
    const seg = typeof v === 'string' ? { t: v, c: plain } : v;
    return [{ t: fit(seg.t, widths.get(i)!), c: seg.c }, { t: ' '.repeat(GAP), c: 'gray' }];
  })];
  const head = row([...cells(columns.map((c) => c.head), 'darkgray'), ...(acts ? [{ t: 'ACTIONS', c: 'darkgray' } as Seg] : [])]);
  return [head, ...rows.map((r) => {
    const segs = cells(r.cells, r.color ?? 'gray');
    const hits: Hit[] = [];
    let at = segs.reduce((n, s) => n + s.t.length, 0);
    for (const a of r.actions ?? []) {
      if (at + a.label.length > width) break;
      hits.push({ from: at + 1, to: at + a.label.length, command: a.command, ...(a.run ? { run: true } : {}) });
      segs.push({ t: a.label, c: 'cyan' }, { t: ' '.repeat(GAP), c: 'gray' });
      at += a.label.length + GAP;
    }
    return row(segs, hits, r.command);
  })];
}

/** Text broken at spaces into lines of at most `width` columns, each starting with `indent` spaces; nothing is cut off. */
export function wrap(text: string, width: number, color: Color, indent = 2): ViewRow[] {
  const room = Math.max(10, width - indent);
  const lines: string[] = [];
  let cur = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let w = word;
    while (w.length > room) { if (cur) { lines.push(cur); cur = ''; } lines.push(w.slice(0, room)); w = w.slice(room); }
    if (cur && cur.length + 1 + w.length > room) { lines.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) lines.push(cur);
  return (lines.length ? lines : ['']).map((l) => row([{ t: ' '.repeat(indent) + l, c: color }]));
}

/** A row of buttons, each a click target; one that does not fit goes on the next row. */
export function buttons(actions: readonly Action[], width: number, indent = 2): ViewRow[] {
  const out: ViewRow[] = [];
  let segs: Seg[] = [{ t: ' '.repeat(indent), c: 'gray' }];
  let hits: Hit[] = [];
  let at = indent;
  for (const a of actions) {
    const label = `[ ${a.label} ]`;
    if (at + label.length > width && hits.length) { out.push(row(segs, hits)); segs = [{ t: ' '.repeat(indent), c: 'gray' }]; hits = []; at = indent; }
    hits.push({ from: at + 1, to: at + label.length, command: a.command, ...(a.run ? { run: true } : {}) });
    segs.push({ t: label, c: 'cyan' }, { t: ' ', c: 'gray' });
    at += label.length + 1;
  }
  if (hits.length) out.push(row(segs, hits));
  return out;
}
