/** Markdown within a line as spans of a color and a weight, and spans cut into rows by the columns they take on screen. */
import { displayWidth, type Color } from '../../ui/ansi.ts';

export interface Style { bold?: boolean; italic?: boolean; strike?: boolean }
export interface Span extends Style { t: string; c: Color }
export interface Shown {
  text: string; spans: Span[];
  /** The run of steps a click on this row opens or folds. */
  fold?: number;
  /** This row carries on the one above it: what stood between them in the text. */
  join?: string;
  /** How many columns at its start are drawn around the text and are not part of it; `all` when no part of it is. */
  frame?: number | 'all';
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', copy: '©', rarr: '→', larr: '←', times: '×', check: '✓' };
const entity = (all: string, name: string): string => {
  if (name[0] !== '#') return ENTITIES[name] ?? all;
  const n = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return n > 31 && n <= 0x10ffff && !(n >= 0x7f && n < 0xa0) && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : all;
};
const TAGS = /^<\/?(?:b|strong|i|em|u|s|del|kbd|sub|sup|small|span|code|mark|details|summary|p|div)(?:\s[^<>]*)?>/i;
const same = (a: Span, b: Span): boolean => a.c === b.c && !a.bold === !b.bold && !a.italic === !b.italic && !a.strike === !b.strike;
export function push(spans: Span[], s: Span): void { const last = spans.at(-1); if (last && same(last, s)) last.t += s.t; else if (s.t) spans.push({ ...s }); }

/** Where the marks opened just before `from` close, past code and escaped marks; -1 when they do not. */
function closing(text: string, from: number, mark: string): number {
  for (let i = from; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\\') { i++; continue; }
    if (c === '`') { const run = /^`+/.exec(text.slice(i))![0], end = text.indexOf(run, i + run.length); i = end < 0 ? i + run.length - 1 : end + run.length - 1; continue; }
    if (!text.startsWith(mark, i)) continue;
    let run = 0;
    while (text[i + run] === mark[0]) run++;
    // A single mark is not closed by a pair of them: that pair opens or closes something of its own.
    const fits = mark.length === 1 ? run !== 2 : run >= mark.length;
    const word = mark[0] === '_' && /\w/.test(text[i + run] ?? '');
    if (fits && i > from && !/\s/.test(text[i - 1]!) && !word) return mark.length === 1 ? i : i + run - mark.length;
    i += run - 1;
  }
  return -1;
}

/** Bold, italic, struck out, code and links within a line, also one inside another. */
export function inline(text: string, color: Color, style: boolean | Style = {}): Span[] {
  const spans: Span[] = [];
  const base: Style = typeof style === 'boolean' ? (style ? { bold: true } : {}) : style;
  const put = (t: string, more: Partial<Span> = {}): void => push(spans, { t, c: color, ...base, ...more });
  const all = (list: Span[]): void => { for (const s of list) push(spans, s); };
  for (let i = 0; i < text.length;) {
    const rest = text.slice(i), c = rest[0]!;
    if (c === '\\' && /^\\[!-/:-@[-`{-~]/.test(rest)) { put(rest[1]!); i += 2; continue; }
    if (c === '`') {
      const run = /^`+/.exec(rest)![0], end = text.indexOf(run, i + run.length);
      if (end > 0 && text[end + run.length] !== '`') {
        const inner = text.slice(i + run.length, end);
        put(/^ .*[^ ].* $/.test(inner) ? inner.slice(1, -1) : inner, { c: 'yellow' });
        i = end + run.length;
      } else { put(run); i += run.length; }
      continue;
    }
    const link = c === '[' || c === '!' ? /^(!?)\[((?:[^[\]\\]|\\.|\[[^\]]*\])*)\]\(\s*<?((?:[^()\s<>]|\([^()\s]*\))*)>?(?:\s+["'][^)]*["'])?\s*\)/.exec(rest) : null;
    if (link) {
      const [whole, picture, label = '', to = ''] = link;
      const shown = inline(label || to, color, base);
      if (picture) put('picture: ', { c: 'darkgray' });
      all(shown);
      if (to && to !== shown.map((s) => s.t).join('')) put(` (${to})`, { c: 'darkgray', bold: false });
      i += whole.length;
      continue;
    }
    if (c === '<') {
      const address = /^<((?:https?:\/\/|mailto:)[^>\s]+)>/.exec(rest);
      if (address) { put(address[1]!); i += address[0].length; continue; }
      const cut = /^<br\s*\/?>/i.exec(rest);
      if (cut) { put(' '); i += cut[0].length; continue; }
      const tag = TAGS.exec(rest);
      if (tag) { i += tag[0].length; continue; }
    }
    if (c === '&') {
      const m = /^&(#\d{1,7}|#x[\da-f]{1,6}|[a-z]{2,8});/i.exec(rest);
      if (m) { put(entity(m[0], m[1]!)); i += m[0].length; continue; }
    }
    if (c === '*' || c === '_' || c === '~') {
      const run = new RegExp(`^\\${c}+`).exec(rest)![0];
      const inWord = c === '_' && /\w/.test(text[i - 1] ?? '');
      const mark = c === '~' ? (run.length === 2 ? '~~' : '') : run.length >= 2 ? c.repeat(2) : c;
      const from = i + mark.length;
      const end = mark && !inWord && /\S/.test(text[from] ?? ' ') ? closing(text, from, mark) : -1;
      if (end > 0) {
        all(inline(text.slice(from, end), color, { ...base, ...(c === '~' ? { strike: true } : mark.length === 2 ? { bold: true } : { italic: true }) }));
        i = end + mark.length;
      } else { put(run); i += run.length; }
      continue;
    }
    const plain = /^[^\\`[!<&*_~]+/.exec(rest)?.[0] ?? c;
    put(plain);
    i += plain.length;
  }
  return spans;
}

export const widthOf = (spans: readonly Span[]): number => spans.reduce((n, s) => n + displayWidth(s.t), 0);
export const shown = (spans: Span[]): Shown => ({ text: spans.map((s) => s.t).join(''), spans });

/** The start of a word that fits in this many columns; at least one character, so nothing repeats for ever. */
function fitting(word: string, columns: number): string {
  let kept = '', used = 0;
  for (const ch of word) { const w = displayWidth(ch); if ((kept || columns <= 0) && used + w > columns) break; kept += ch; used += w; }
  return kept;
}

/** Cuts a line's spans into rows at spaces; later rows are indented under the first one's text. */
export function wrapSpans(spans: readonly Span[], width: number, indent = 0): Shown[] {
  const hang = Math.min(indent, Math.floor(width / 2));
  const rows: { spans: Span[]; used: number; join?: string }[] = [{ spans: [], used: 0 }];
  const next = (join: string): void => { rows.push({ spans: hang ? [{ t: ' '.repeat(hang), c: 'gray' }] : [], used: hang, join }); };
  // A word may be drawn in several ways, such as code with a comma after it; it is still cut only at a space.
  const words: Span[][] = [[]];
  for (const span of spans) for (const t of span.t.split(/(?<= )/)) { words.at(-1)!.push({ ...span, t }); if (t.endsWith(' ')) words.push([]); }
  words.forEach((word, n) => {
    const wide = displayWidth(word.map((s) => s.t).join('').trimEnd());
    if (rows.at(-1)!.used + wide > width && rows.at(-1)!.used > (rows.length > 1 ? hang : 0)) next(n ? ' ' : '');
    for (const span of word) {
      let row = rows.at(-1)!, rest = span.t;
      while (row.used + displayWidth(rest.trimEnd()) > width) {
        const piece = fitting(rest, width - row.used);
        push(row.spans, { ...span, t: piece });
        rest = rest.slice(piece.length);
        next('');
        row = rows.at(-1)!;
      }
      const text = row.used + displayWidth(rest) > width ? rest.trimEnd() : rest;
      if (!text) continue;
      push(row.spans, { ...span, t: text });
      row.used += displayWidth(text);
    }
  });
  return rows.map((r) => ({ ...shown(r.spans), ...(r.join === undefined ? {} : { join: r.join, ...(hang ? { frame: hang } : {}) }) }));
}
