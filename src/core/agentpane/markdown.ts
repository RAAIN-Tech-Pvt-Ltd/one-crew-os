/**
 * A session's transcript as it is read on screen: requests, steps and results marked, and the agent's markdown shown
 * as headings, lists, tables and code instead of its punctuation.
 */
import type { Color } from '../../ui/ansi.ts';
import type { Line } from './steps.ts';

export interface Span { t: string; c: Color; bold?: boolean }
export interface Shown { text: string; spans: Span[]; /** The run of steps a click on this row opens or folds. */ fold?: number }

const length = (spans: readonly Span[]): number => spans.reduce((n, s) => n + s.t.length, 0);
const shown = (spans: Span[]): Shown => ({ text: spans.map((s) => s.t).join(''), spans });

/** Bold, code and links within a line. */
export function inline(text: string, color: Color, bold = false): Span[] {
  const spans: Span[] = [];
  const plain = (t: string) => { if (t) spans.push({ t, c: color, ...(bold ? { bold } : {}) }); };
  const mark = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let at = 0;
  for (let m = mark.exec(text); m; m = mark.exec(text)) {
    plain(text.slice(at, m.index));
    if (m[1] !== undefined) spans.push({ t: m[1], c: color, bold: true });
    else if (m[2] !== undefined) spans.push({ t: m[2], c: 'yellow' });
    else { plain(m[3]!); if (m[4] !== m[3]) spans.push({ t: ` (${m[4]})`, c: 'darkgray' }); }
    at = m.index + m[0].length;
  }
  plain(text.slice(at));
  return spans;
}

/** Cuts a line's spans into rows at spaces; later rows are indented under the first one's text. */
export function wrapSpans(spans: Span[], width: number, indent = 0): Shown[] {
  const rows: Span[][] = [[]];
  const hang = Math.min(indent, Math.floor(width / 2));
  const next = () => rows.push(hang ? [{ t: ' '.repeat(hang), c: 'gray' }] : []);
  for (const span of spans) {
    for (let word of span.t.split(/(?<= )/)) {
      let row = rows.at(-1)!;
      if (length(row) + word.trimEnd().length > width && length(row) > hang) { next(); row = rows.at(-1)!; }
      while (length(row) + word.trimEnd().length > width) {
        const fits = width - length(row);
        row.push({ ...span, t: word.slice(0, fits) });
        word = word.slice(fits);
        next();
        row = rows.at(-1)!;
      }
      const last = row.at(-1);
      const text = word.slice(0, width - length(row));
      if (!text) continue;
      if (last && last.c === span.c && last.bold === span.bold) last.t += text; else row.push({ ...span, t: text });
    }
  }
  return rows.map(shown);
}

/** The rows of a markdown table in columns that line up; the widest columns give way when it does not fit. */
function table(lines: readonly string[], width: number): Shown[] {
  const cells = lines.map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim().replace(/\*\*|`/g, '')));
  const ruled = cells.length > 1 && cells[1]!.every((c) => /^:?-+:?$/.test(c));
  const body = cells.filter((_, i) => !(ruled && i === 1));
  const columns = Math.max(...body.map((r) => r.length));
  const wide = Array.from({ length: columns }, (_, i) => Math.max(1, ...body.map((r) => (r[i] ?? '').length)));
  while (wide.reduce((n, w) => n + w, 0) + 3 * (columns - 1) > width && Math.max(...wide) > 4) wide[wide.indexOf(Math.max(...wide))]!--;
  const fit = (t: string, w: number) => (t.length > w ? `${t.slice(0, w - 1)}…` : t.padEnd(w));
  const rows = body.map((r, n) => shown([{ t: wide.map((w, i) => fit(r[i] ?? '', w)).join(' │ ').slice(0, width), c: 'gray', ...(ruled && n === 0 ? { bold: true } : {}) }]));
  if (ruled) rows.splice(1, 0, shown([{ t: wide.map((w) => '─'.repeat(w)).join('─┼─').slice(0, width), c: 'darkgray' }]));
  return rows;
}

/** Every row of a transcript, ready to draw at this width. */
export function showTranscript(given: readonly (string | Line)[], width: number): Shown[] {
  const lines = given.map((l) => (typeof l === 'string' ? l : l.text));
  const out: Shown[] = [];
  let fenced = false;
  // A command's own answer is shown as it came, columns and all.
  let literal = false;
  let asking = false;
  const add = (spans: Span[], indent = 0) => out.push(...wrapSpans(spans, width, indent));
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const folded = given[i]!;
    if (typeof folded !== 'string' && folded.fold !== undefined) {
      if (out.length && out.at(-1)!.text) out.push({ text: '', spans: [] });
      asking = false;
      out.push({ ...wrapSpans([{ t: `${folded.open ? '▾' : '▸'} ${line}`, c: 'darkgray' }], width)[0]!, fold: folded.fold });
      continue;
    }
    const answered = /^\? (.*) · ([a-z ,]+)$/.exec(line);
    if (answered) { add([{ t: '? ', c: 'yellow' }, { t: answered[1]!, c: 'gray' }, { t: ` · ${answered[2]}`, c: /refused|stopped/.test(answered[2]!) ? 'red' : 'green' }], 2); continue; }
    if (line.startsWith('you> ') || (asking && line.startsWith('     '))) {
      add([{ t: line.startsWith('you> ') ? `❯ ${line.slice(5)}` : `  ${line.slice(5)}`, c: 'green', bold: true }], 2);
      asking = true;
      fenced = false;
      continue;
    }
    // The reply starts on its own row below the request.
    if (asking && line) out.push({ text: '', spans: [] });
    asking = false;
    if (/^ *-- /.test(line)) {
      fenced = false;
      // The end of a reply is a gap, as in the programs' own screens; the sidebar says how it ended.
      if (line === '-- done') { out.push({ text: '', spans: [] }); continue; }
      const tests = /^( *)-- (.*)$/.exec(line)!;
      add([{ t: `${tests[1]}  ⎿ ${tests[2]}`, c: /failed/.test(line) ? 'red' : 'darkgray' }], tests[1]!.length + 4);
      continue;
    }
    const fence = /^\s*```\s*([\w+-]*)/.exec(line);
    if (fence) {
      fenced = !fenced;
      literal = fence[1] === 'text';
      if (fenced && fence[1] && !literal) add([{ t: `  ${fence[1]}`, c: 'darkgray' }]);
      continue;
    }
    if (fenced) { add([{ t: `  ${line}`, c: literal ? 'gray' : 'yellow' }], 2); continue; }
    const step = /^( *)> (\S+) ?(.*)$/.exec(line);
    if (step) {
      // A step as the programs show it: the tool's name, then what it was given. A blank row opens each run of steps.
      const [, lead = '', name = '', given = ''] = step;
      if (!lead && out.length && out.at(-1)!.text && !out.at(-1)!.text.startsWith('●')) out.push({ text: '', spans: [] });
      add([{ t: `${lead}● `, c: 'green' }, { t: name, c: 'gray', bold: true }, ...(given ? [{ t: `(${given})`, c: 'darkgray' as const }] : [])], lead.length + 2);
      continue;
    }
    if (line.startsWith('! ')) { add([{ t: line, c: 'red' }], 2); continue; }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      let end = i;
      while (end + 1 < lines.length && /^\s*\|.*\|\s*$/.test(lines[end + 1]!)) end++;
      out.push(...table(lines.slice(i, end + 1), width));
      i = end;
      continue;
    }
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (heading) { add(inline(heading[1]!, 'cyan', true)); continue; }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { add([{ t: '─'.repeat(Math.min(width, 40)), c: 'darkgray' }]); continue; }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      const lead = `${item[1]}${/\d/.test(item[2]!) ? item[2] : '•'} `;
      add([{ t: lead, c: 'cyan' }, ...inline(item[3]!, 'gray')], lead.length);
      continue;
    }
    if (!line) { out.push({ text: '', spans: [] }); continue; }
    add(inline(line, line.startsWith('  ') ? 'darkgray' : 'gray'), line.length - line.trimStart().length);
  }
  return out;
}
