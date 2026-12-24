import { displayWidth, stripAnsi } from './ansi.ts';

/** Marks a row that continues the line above it. */
export const CONTINUES = '↪ ';

let on = true;
/** Whether the log panels continue a long line on the next rows (the default) or cut it with an ellipsis. */
export function wrapping(): boolean {
  return on;
}
export function setWrapping(value: boolean): void {
  on = value;
}

/** What a terminal row can show of a program's output: no colour codes, tabs as two spaces, no other control characters. */
export function plain(raw: string): string {
  return stripAnsi(raw).replace(/\t/g, '  ').replace(/[\u0000-\u001f\u007f]/g, '');
}

/** The longest prefix of the characters that fits this many columns; at least one character, so a narrow panel still advances. */
function fit(chars: string[], from: number, columns: number): number {
  let used = 0;
  let end = from;
  while (end < chars.length) {
    const w = displayWidth(chars[end]!);
    if (used + w > columns && end > from) break;
    used += w;
    end++;
  }
  return end;
}

/**
 * Where a row that ends at `end` should break so a word is not split: just after the last space in its second half.
 * A row with no space there (a long path, a hash) is cut where it is, so a narrow panel still shows everything.
 */
function atWord(chars: string[], from: number, end: number): number {
  // A row that ends on a space already breaks between words. One that ends just before a space still backs up to an
  // earlier space, so every row that breaks between words ends with one and a row cut mid-word can be told apart.
  if (end >= chars.length || chars[end - 1] === ' ') return end;
  for (let i = end - 1; i > from + (end - from) / 2; i--) if (chars[i] === ' ') return i + 1;
  return end;
}

/**
 * One output line as rows no wider than `width`. Every row after the first starts with the continuation marker, so the
 * rows of one line are told apart from separate lines. A row breaks after a space where it can, so words stay whole.
 * A line that fits comes back as one row, unchanged.
 */
export function wrapLine(raw: string, width: number, marker = CONTINUES): string[] {
  const text = plain(raw);
  const chars = Array.from(text);
  const columns = Math.max(1, width);
  if (displayWidth(text) <= columns) return [text];
  const rows: string[] = [];
  const first = atWord(chars, 0, fit(chars, 0, columns));
  rows.push(chars.slice(0, first).join(''));
  const room = Math.max(1, columns - displayWidth(marker));
  for (let at = first; at < chars.length;) {
    const end = atWord(chars, at, fit(chars, at, room));
    const piece = chars.slice(at, end).join('');
    // A row that starts at the space between two words shows that space as the marker's own, not as a second space.
    rows.push(piece.startsWith(' ') && !piece.startsWith('  ') && marker.endsWith(' ') ? marker.slice(0, -1) + piece : marker + piece);
    at = end;
  }
  return rows;
}

/** The last `rows` rows of these lines when each is wrapped to `width`. */
export function wrapTail(lines: string[], width: number, rows: number): string[] {
  const out: string[] = [];
  for (let i = lines.length - 1; i >= 0 && out.length < rows; i--) out.unshift(...wrapLine(lines[i]!, width));
  return out.slice(-rows);
}

/** The rows from line `from` on, wrapped to `width`, and how many lines they cover (the last may be cut off). */
export function wrapFrom(lines: string[], from: number, width: number, rows: number): { rows: string[]; lines: number } {
  const out: string[] = [];
  let shown = 0;
  for (let i = from; i < lines.length && out.length < rows; i++) {
    out.push(...wrapLine(lines[i]!, width));
    shown++;
  }
  return { rows: out.slice(0, rows), lines: shown };
}

/** One line in full, for reading or copying: the position first, then the text cut into rows with no marker to copy along. */
export function expandLine(lines: string[], index: number, width: number, arrived?: number | null): string[] {
  const text = plain(lines[index] ?? '');
  const head = `line ${index + 1} of ${lines.length}, ${Array.from(text).length} characters${arrived === undefined ? '' : arrived === null ? ', arrival time not recorded' : `, arrived ${new Date(arrived).toTimeString().slice(0, 8)}`}`;
  return [head, '', ...wrapLine(text, width, '')];
}

/**
 * A message as rows no wider than `width`, broken between words; the rows after the first are indented by `indent`.
 * For short notices and errors, where a reader takes a cut word or a cut-off end for a mistake.
 */
export function wrapWords(raw: string, width: number, indent = '  '): string[] {
  const text = plain(raw);
  if (displayWidth(text) <= width) return [text];
  const rows: string[] = [];
  let row = '';
  const room = (): number => Math.max(1, width - (rows.length ? displayWidth(indent) : 0));
  for (const word of text.split(/ +/)) {
    const next = row ? `${row} ${word}` : word;
    if (displayWidth(next) <= room() || !row) { row = next; continue; }
    rows.push(row);
    row = word;
  }
  if (row) rows.push(row);
  // A single word wider than the row (a long path) is cut into pieces rather than run off the edge.
  const out: string[] = [];
  for (const r of rows) {
    let rest = r;
    while (rest) {
      const piece = wrapLine(rest, out.length ? Math.max(1, width - displayWidth(indent)) : width, '')[0]!;
      out.push(out.length ? indent + piece : piece);
      rest = rest.slice(piece.length);
    }
  }
  return out;
}
