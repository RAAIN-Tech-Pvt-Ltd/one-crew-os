/**
 * Text selection on the deck's own screen. A terminal that reports the mouse to a program no longer selects by itself,
 * so the program does: drag over rows, release, and the text is on the clipboard.
 */
export interface Point { x: number; y: number }

/** The two ends in reading order. */
function ordered(a: Point, b: Point): [Point, Point] {
  return a.y < b.y || (a.y === b.y && a.x <= b.x) ? [a, b] : [b, a];
}

/** The columns of screen row `y` (1 based) that the selection covers, as string offsets, or null. */
export function span(y: number, a: Point, b: Point, length: number): [number, number] | null {
  const [from, to] = ordered(a, b);
  if (y < from.y || y > to.y) return null;
  const start = y === from.y ? from.x - 1 : 0;
  const end = y === to.y ? to.x : length;
  return end > start ? [Math.min(start, length), Math.min(end, length)] : null;
}

/** What the selection reads as: panel borders and the padding at the end of each row are not part of the text. */
export function selectedText(rows: readonly string[], a: Point, b: Point): string {
  const out: string[] = [];
  rows.forEach((row, i) => {
    const s = span(i + 1, a, b, row.length);
    if (!s) return;
    const piece = row.slice(s[0], s[1]);
    // A row that is only a panel's top or bottom edge holds no text.
    if (/^\+-*\+?\s*$/.test(piece.trim())) return;
    out.push(piece.replace(/^\| ?/, '').replace(/\s*\|?\s*$/, ''));
  });
  return out.join('\n').replace(/^\n+|\n+$/g, '');
}

/** The ends of the word (a double click) or of the row's text (a triple click) under a point, or null on blank space. */
export function around(rows: readonly string[], at: Point, what: 'word' | 'line'): [Point, Point] | null {
  const row = rows[at.y - 1] ?? '';
  const i = at.x - 1;
  if (what === 'line') {
    const text = row.trimEnd();
    return text ? [{ x: 1, y: at.y }, { x: text.length, y: at.y }] : null;
  }
  const part = /[^\s|]/;
  if (!part.test(row[i] ?? ' ')) return null;
  let from = i;
  let to = i;
  while (from > 0 && part.test(row[from - 1]!)) from--;
  while (to + 1 < row.length && part.test(row[to + 1]!)) to++;
  return [{ x: from + 1, y: at.y }, { x: to + 1, y: at.y }];
}

/** The terminal's own clipboard request (OSC 52). Terminals that do not support it ignore it. */
export const osc52 = (text: string): string => `\u001b]52;c;${Buffer.from(text, 'utf8').toString('base64')}\u0007`;
