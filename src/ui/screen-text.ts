/**
 * How the question screens (setup, uninstall) look in a terminal: lines wrapped under their own column, and headings,
 * choices and results coloured. The screens say plain text; only the terminal dresses it.
 */
import { paint } from './ansi.ts';

/** A readable measure: never wider than this, however wide the window is. */
export const textWidth = (columns: number | undefined): number => Math.max(40, Math.min((columns ?? 80) - 2, 78));

/** Where the second line of a wrapped one begins: under the description of a two-column line, else under its start. */
function hang(line: string, width: number): number {
  const columns = /^(\s*(?:\d+\)\s+|\d+\s+\[[ x]\]\s+|\[\d\]\s+|- )?\S.*?\s{2,})\S/.exec(line);
  if (columns && columns[1]!.length <= width * 0.65) return columns[1]!.length;
  return /^\s*(?:\d+\)\s+|- |\+ )?/.exec(line)![0].length;
}

export function wrapLine(line: string, width: number): string[] {
  const out: string[] = [];
  const indent = ' '.repeat(hang(line, width));
  let rest = line;
  while (rest.length > width) {
    const at = rest.lastIndexOf(' ', width);
    // A word longer than the room, such as a path, is left whole so it can still be copied.
    const cut = at > indent.length ? at : rest.indexOf(' ', width);
    if (cut < 0) break;
    out.push(rest.slice(0, cut).trimEnd());
    rest = indent + rest.slice(cut).trimStart();
  }
  out.push(rest);
  return out;
}

function colour(line: string): string {
  if (/^─+$/.test(line)) return paint(line, 'darkgray');
  if (/^(Step \d+ of \d+:|OneCrew OS |Will be |Done\.)/.test(line)) return paint(line, 'cyan');
  if (/^(\s*ok\s|\[\d+\/\d+\] done)/.test(line)) return paint(line, 'green');
  if (/^(\s*missing\s|\[\d+\/\d+\] (kept|not run))/.test(line)) return paint(line, 'yellow');
  if (/^\[\d+\/\d+\] failed/.test(line)) return paint(line, 'red');
  return line.replace(/^(\s*)(\d+\))/, (_all, space: string, number: string) => `${space}${paint(number, 'cyan')}`);
}

export function screenText(text: string, columns: number | undefined): string {
  const width = textWidth(columns);
  // Coloured after wrapping, so the codes never count towards a line's length.
  return text.split('\n').flatMap((line) => wrapLine(line, width)).map(colour).join('\n');
}

/** A question stands apart from what led to it, with a mark where the answer is typed. */
export function promptText(question: string, columns: number | undefined): string {
  const lines = question.split('\n');
  const last = wrapLine(lines.pop()!.trim(), textWidth(columns) - 4);
  return `${lines.length ? `${screenText(lines.join('\n'), columns)}\n` : ''}\n${paint('›', 'cyan')} ${last.join('\n  ')} `;
}
