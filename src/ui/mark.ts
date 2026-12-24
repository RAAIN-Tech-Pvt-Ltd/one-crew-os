/**
 * The logo in text cells: chevron, three lines and three dots on its tile. For terminals that cannot draw its image,
 * and for the loading screen, which appears before the terminal has been asked anything.
 */
import { coloring } from './ansi.ts';
import type { Color } from './ansi.ts';

/** Whether the terminal shows exact colours; without that the nearest of the sixteen is used. */
export const trueColour = (env: NodeJS.ProcessEnv = process.env): boolean => /truecolor|24bit/i.test(env.COLORTERM ?? '') || Boolean(env.WT_SESSION) || env.TERM_PROGRAM === 'vscode';

// As the logo: the chevron on the left with a gap before the lines, the middle line shorter and its dot further in.
const MARK = ['╲  ━━━ ● ', ' ❯ ━━ ●  ', '╱  ━━━ ● '];
export const MARK_COLUMNS = MARK[0]!.length;
export const MARK_ROWS = MARK.length;

/**
 * One row: the plain cells, and where colour is on the same cells in the logo's colours. `lit` is the row whose dot is
 * lit, for the loading screen's pulse; the cells stay the same, so the pulse costs a redraw of three rows.
 */
export function markCell(row: number, lit?: number): { t: string; c: Color; ansi?: string } {
  const t = MARK[row]!;
  if (!coloring()) return { t, c: 'cyan' };
  const exact = trueColour();
  const dot = row === lit ? '255;255;255' : row === 1 ? '251;191;36' : '94;234;212';
  const body = exact ? t.replace('●', `\u001b[38;2;${dot}m●`) : row === lit ? t.replace('●', '\u001b[93m●\u001b[97m') : t;
  return { t, c: 'cyan', ansi: `${exact ? '\u001b[48;2;13;108;136;38;2;255;255;255m' : '\u001b[46;97m'}${body}\u001b[0m` };
}
