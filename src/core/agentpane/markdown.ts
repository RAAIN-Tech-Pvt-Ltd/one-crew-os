/**
 * A session's transcript as it is read on screen: requests, steps and results marked, and the agent's markdown shown
 * as headings, lists, tables and code instead of its punctuation.
 */
import { displayWidth, type Color } from '../../ui/ansi.ts';
import { code, codeLine, type Held } from './code.ts';
import { inline, shown, widthOf, wrapSpans, type Shown, type Span } from './inline.ts';
import type { Line } from './steps.ts';
import { EDIT_MARK, fence, isSaid, outcomeOf, PLAN, RESULT, taskOf, THOUGHT, tookOf, toolName, unsaid, type Fence, type Task } from './transcript.ts';

export { code, inline, wrapSpans };
export type { Shown, Span };

const BLANK = (): Shown => ({ text: '', spans: [] });
/** A row drawn after something else at its start, such as the mark of a quote; that something is not part of its text. */
const behind = (lead: Span, row: Shown): Shown => ({
  ...row, ...shown([lead, ...row.spans]), frame: row.frame === 'all' ? 'all' : (row.frame ?? 0) + displayWidth(lead.t),
});

const RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
/** The cells of a table's row: a bar in code or after a backslash is part of the text. */
function cellsOf(line: string): string[] {
  const cells = [''];
  let ticks = '';
  const text = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\\' && text[i + 1] === '|') { cells[cells.length - 1] += '|'; i++; continue; }
    if (c === '`') {
      const run = /^`+/.exec(text.slice(i))![0];
      if (!ticks && text.indexOf(run, i + run.length) > 0) ticks = run; else if (ticks === run) ticks = '';
      cells[cells.length - 1] += run; i += run.length - 1; continue;
    }
    if (c === '|' && !ticks) cells.push(''); else cells[cells.length - 1] += c;
  }
  return cells.map((c) => c.trim());
}

const NARROWEST = 8;
/**
 * A markdown table in columns that line up. The widest columns give way when it does not fit, and their text goes on
 * below; with too many columns for the screen each row is told as a list of its own.
 */
function table(lines: readonly string[], width: number): Shown[] {
  const ruled = lines.length > 1 && RULE.test(lines[1]!);
  const sides = ruled ? cellsOf(lines[1]!).map((c) => (/^:-+:$/.test(c) ? 'middle' : /-:$/.test(c) ? 'end' : 'start')) : [];
  const rows = lines.filter((_, i) => !(ruled && i === 1)).map((l, n) => cellsOf(l).map((c) => inline(c, 'gray', ruled && n === 0)));
  const columns = Math.max(...rows.map((r) => r.length));
  const wide = Array.from({ length: columns }, (_, i) => Math.max(1, ...rows.map((r) => widthOf(r[i] ?? []))));
  const total = (): number => wide.reduce((n, w) => n + w, 0) + 3 * (columns - 1);
  while (total() > width && Math.max(...wide) > NARROWEST) wide[wide.indexOf(Math.max(...wide))]!--;
  if (total() > width) {
    const head = ruled ? rows[0]! : [];
    return rows.slice(ruled ? 1 : 0).flatMap((r, n) => [...(n ? [shown([{ t: '─'.repeat(Math.min(width, 20)), c: 'darkgray' }])] : []),
      ...r.flatMap((c, i) => (c.length ? wrapSpans([...(head[i]?.length ? [...head[i]!, { t: ': ', c: 'gray' as const, bold: true }] : []), ...c], width, 2) : []))]);
  }
  const out = rows.flatMap((r) => {
    const cells = wide.map((w, i) => wrapSpans(r[i] ?? [], w));
    return Array.from({ length: Math.max(...cells.map((c) => c.length)) }, (_, n) => shown(cells.flatMap((c, i): Span[] => {
      const spans = c[n]?.spans ?? [], room = wide[i]! - widthOf(spans);
      const before = sides[i] === 'end' ? room : sides[i] === 'middle' ? Math.floor(room / 2) : 0;
      return [...(i ? [{ t: ' │ ', c: 'darkgray' as const }] : []), ...(before ? [{ t: ' '.repeat(before), c: 'gray' as const }] : []), ...spans, ...(room - before ? [{ t: ' '.repeat(room - before), c: 'gray' as const }] : [])];
    })));
  });
  const rule = (): Shown => ({ ...shown([{ t: wide.map((w) => '─'.repeat(w)).join('─┼─'), c: 'darkgray' }]), frame: 'all' });
  if (ruled) out.splice(Math.max(...wide.map((w, i) => wrapSpans(rows[0]![i] ?? [], w).length)), 0, rule());
  return out;
}

const task = (t: Task): Span[] => (t.status === 'completed' ? [{ t: '☑ ', c: 'green' }, ...inline(t.title, 'darkgray')]
  : t.status === 'in_progress' ? [{ t: '◐ ', c: 'yellow' }, ...inline(t.title, 'gray', true)] : [{ t: '☐ ', c: 'darkgray' }, ...inline(t.title, 'gray')]);

/** What an agent wrote, in markdown, as rows. */
export function prose(lines: readonly string[], width: number, color: Color = 'gray'): Shown[] {
  const out: Shown[] = [];
  const gap = (): void => { if (out.length && out.at(-1)!.text) out.push(BLANK()); };
  let open: Fence, lang = '', held: Held | undefined;
  /** A command's own answer is shown as it came, columns and all. */
  let literal = false;
  /** How far a fence stands in: code in a list is as deep as the list. */
  let deep = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/\t/g, '    ');
    const f = fence(line, open);
    if (f.edge) {
      if (f.open !== undefined) {
        lang = f.lang; literal = lang === 'text'; held = undefined; deep = Math.min(line.length - line.trimStart().length, 8);
        if (!literal) out.push({ ...wrapSpans([{ t: `${' '.repeat(deep)}┌ ${lang || 'code'}`, c: 'darkgray' }], width)[0]!, frame: 'all' });
      } else if (!literal) out.push({ ...shown([{ t: `${' '.repeat(deep)}└`, c: 'darkgray' }]), frame: 'all' });
      open = f.open;
      continue;
    }
    if (open !== undefined) {
      const text = line.startsWith(' '.repeat(deep)) ? line.slice(deep) : line.trimStart();
      const lead: Span = { t: literal ? '  ' : `${' '.repeat(deep)}│ `, c: 'darkgray' };
      let spans: Span[] = [{ t: text, c: 'gray' }];
      if (!literal) ({ spans, held } = { held: undefined, ...codeLine(text, lang, held) });
      out.push(...wrapSpans(spans, Math.max(10, width - lead.t.length), 0).map((r) => behind(lead, r)));
      continue;
    }
    if (!line.trim()) { gap(); continue; }
    if (/^\s{0,3}>/.test(line)) {
      let end = i;
      while (/^\s{0,3}>/.test(lines[end + 1] ?? '')) end++;
      out.push(...prose(lines.slice(i, end + 1).map((l) => l.replace(/^\s{0,3}> ?/, '')), Math.max(10, width - 2), color).map((r) => behind({ t: '▎ ', c: 'darkgray' }, r)));
      i = end;
      continue;
    }
    if (line.includes('|') && (RULE.test(lines[i + 1] ?? '') && lines[i + 1]!.includes('-') && lines[i + 1]!.includes('|') || /^\s*\|.*\|\s*$/.test(line))) {
      let end = i;
      while (lines[end + 1]?.trim() && lines[end + 1]!.includes('|')) end++;
      out.push(...table(lines.slice(i, end + 1), width));
      i = end;
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line);
    if (heading) { gap(); out.push(...wrapSpans(inline(heading[2]!, heading[1]!.length < 4 ? 'cyan' : 'gray', true), width)); continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push({ ...shown([{ t: '─'.repeat(Math.min(width, 40)), c: 'darkgray' }]), frame: 'all' }); continue; }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(line);
    if (item) {
      const [, space = '', mark = '', box, rest = ''] = item;
      const bullet = /\d/.test(mark) ? mark : ['•', '◦', '▪'][Math.min(2, Math.floor(space.length / 2))]!;
      const lead = box !== undefined ? `${space}${box === ' ' ? '☐' : '☑'} ` : `${space}${bullet} `;
      out.push(...wrapSpans([{ t: lead, c: box !== undefined && box !== ' ' ? 'green' : 'cyan' }, ...inline(rest, color)], width, displayWidth(lead)));
      continue;
    }
    const lead = line.length - line.trimStart().length;
    line.trimStart().split(/<br\s*\/?>/i).forEach((part) => out.push(...wrapSpans([...(lead ? [{ t: ' '.repeat(lead), c: color }] : []), ...inline(part.trimStart(), color)], width, lead)));
  }
  while (out.length && !out.at(-1)!.text) out.pop();
  return out;
}

const NOTE = /^ *-- /, KNOWN_NOTE = /^ *-- (?:done$|failed\b|tests (?:passed|failed)|handed |reading |refused|took |brought )/;
const STEP = /^( *)> ([A-Za-z_][^\s]*) ?(.*)$/;

/** Every row of a transcript, ready to draw at this width. */
export function showTranscript(given: readonly (string | Line)[], width: number): Shown[] {
  const lines = given.map((l) => (typeof l === 'string' ? l : l.text));
  const out: Shown[] = [];
  const gap = (): void => { if (out.length && out.at(-1)!.text) out.push(BLANK()); };
  /** What the rows drawn last were; a blank row stands between two kinds. */
  let kind = '';
  const now = (k: 'asked' | 'said' | 'work' | 'plan' | 'output'): void => { if (kind && kind !== k) gap(); kind = k; };
  const add = (spans: Span[], indent = 0) => out.push(...wrapSpans(spans, width, indent));
  let said: string[] = [], open: Fence;
  const flush = (): void => {
    if (!said.length) return;
    const rows = prose(said, width);
    const blank = !said[0];
    said = [];
    if (blank) gap();
    if (!rows.length) return;
    now('said');
    out.push(...rows);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!, folded = given[i]!;
    if (typeof folded !== 'string' && folded.fold !== undefined) {
      flush(); now('work');
      out.push({ ...wrapSpans([{ t: `${folded.open ? '▾' : '▸'} ${line}`, c: 'darkgray' }], width)[0]!, fold: folded.fold, frame: 'all' });
      continue;
    }
    const asks = line.startsWith('you> ');
    // Inside a fence only what a program writes at its end, or a new request, is not code.
    if (!asks && (isSaid(line) || (open !== undefined && !KNOWN_NOTE.test(line)))) { const text = unsaid(line); open = fence(text, open).open; said.push(text); continue; }
    open = undefined;
    if (asks || (kind === 'asked' && !said.length && line.startsWith('     '))) {
      flush(); if (asks) { if (kind) gap(); kind = 'asked'; }
      out.push(...wrapSpans([{ t: `${asks ? '❯ ' : '  '}${line.slice(5)}`, c: 'green', bold: true }], width, 2).map((r, n) => (n ? r : { ...r, frame: 2 })));
      continue;
    }
    const answered = /^\? (.*) · ([a-z ,]+)$/.exec(line);
    if (answered) { flush(); now('work'); add([{ t: '? ', c: 'yellow' }, { t: answered[1]!, c: 'gray' }, { t: ` · ${answered[2]}`, c: /refused|stopped/.test(answered[2]!) ? 'red' : 'green' }], 2); continue; }
    if (NOTE.test(line)) {
      flush();
      // The end of a reply is a gap, as in the programs' own screens; the sidebar says how it ended.
      if (line === '-- done') { gap(); continue; }
      now('work');
      const [, lead = '', text = ''] = /^( *)-- (.*)$/.exec(line)!;
      add([{ t: `${lead}  ⎿ ${text}`, c: /failed/.test(line) ? 'red' : 'darkgray' }], lead.length + 4);
      continue;
    }
    if (line.startsWith(PLAN)) {
      const t = taskOf(line);
      if (t) { flush(); now('plan'); add(task(t), 2); continue; }
    }
    if (line.startsWith(THOUGHT)) { flush(); now('work'); add([{ t: `  ${line.slice(1).trim()}`, c: 'darkgray', italic: true }], 2); continue; }
    if (line.startsWith(EDIT_MARK)) {
      flush(); now('work');
      const body = line.slice(1);
      add([{ t: `  ${body}`, c: body.startsWith('+') ? 'green' : body.startsWith('-') ? 'red' : 'darkgray' }], 4);
      continue;
    }
    if (line.startsWith(RESULT)) {
      flush(); now('work');
      const head = outcomeOf(line);
      if (!head) continue;
      for (let first = true; lines[i + 1]?.startsWith(`${RESULT} `); first = false) out.push(...wrapSpans([{ t: lines[++i]!.slice(2), c: head.ok ? 'darkgray' : 'red' }], Math.max(10, width - 4)).map((r, n) => behind({ t: first && !n ? '  ⎿ ' : '    ', c: 'darkgray' }, r)));
      continue;
    }
    const step = STEP.exec(line);
    if (step) {
      flush(); now('work');
      // A step as the programs show it: the tool's name, what it was given, and how it went.
      const [, lead = '', name = '', about = ''] = step;
      let at = i + 1;
      while (lines[at]?.startsWith(EDIT_MARK)) at++;
      const end = lead ? undefined : outcomeOf(lines[at]), live = typeof folded !== 'string' && folded.live;
      const took = end ? tookOf(end.ms) : '';
      add([{ t: `${lead}● `, c: end?.ok === false ? 'red' : live ? 'yellow' : 'green' }, { t: toolName(name), c: 'gray', bold: true }, ...(about ? [{ t: `(${about})`, c: 'darkgray' as const }] : []),
        ...(end?.ok === false ? [{ t: ' · failed', c: 'red' as const }] : []), ...(took ? [{ t: ` · ${took}`, c: 'darkgray' as const }] : [])], lead.length + 2);
      continue;
    }
    if (line.startsWith('! ')) { flush(); now('work'); add([{ t: line, c: 'red' }], 2); continue; }
    if (line.startsWith('changes: ')) {
      flush(); now('work');
      add([{ t: line, c: 'darkgray' }], 2);
      while (lines[i + 1] && !/^( {2}detail: |-- )/.test(lines[i + 1]!)) add([{ t: lines[++i]!, c: 'yellow' }], 2);
      if (/^ {2}detail: /.test(lines[i + 1] ?? '')) add([{ t: lines[++i]!, c: 'darkgray' }], 2);
      continue;
    }
    // Indented text is a list or code of the reply when it follows one; otherwise it is a program's own output.
    if (line.startsWith('  ') && !said.length && kind !== 'said') { now(kind === 'work' && line.startsWith('    ') ? 'work' : 'output'); add(inline(line, 'darkgray'), line.length - line.trimStart().length); continue; }
    open = fence(line, open).open;
    said.push(line);
  }
  flush();
  return out;
}
