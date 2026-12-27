/**
 * The one row at the top of the terminal: the product, a coloured badge for where it runs, the repository and its
 * branch, then the search, the web link and the theme. Pure, so it is tested without drawing a deck.
 */
import type { WhereBadge } from '../core/places.ts';
import type { StatusView } from '../core/protocol.ts';
import { coloring, type Color } from './ansi.ts';
import { PRODUCT } from './brand.ts';
import type { Theme } from './theme.ts';

export type HeaderRow = { t: string; c: Color; ansi?: string }[];

/** The rows above the page: this one and the line under it. */
export const HEADER_ROWS = 2;

/** The link that opens the web version; a click on it runs `ui open`. */
export const WEB_LABEL = 'open web ↗';
export const SEARCH_LABEL = 'Ctrl+K search';

/**
 * The theme button. Each theme has a mark of its own, one cell wide in every terminal, so that the button is seen to
 * change with every click; a click on it moves to the next theme.
 */
export const THEME_MARKS: Record<Theme, string> = { system: '◐', dark: '●', light: '○' };
export const themeLabel = (theme: Theme): string => `${THEME_MARKS[theme]} ${theme}`;

/** Where a label is in the drawn rows, 1 based, or null while it is not shown. */
export function labelAt(rows: HeaderRow[], label: string): { y: number; from: number; to: number } | null {
  for (const [y, row] of rows.entries()) {
    const at = row.map((s) => s.t).join('').indexOf(label);
    if (at >= 0) return { y: y + 1, from: at + 1, to: at + label.length };
  }
  return null;
}
export const webLinkAt = (rows: HeaderRow[]) => labelAt(rows, WEB_LABEL);

/**
 * Text on a filled colour, one for each place the product runs, so it is seen without being read. The blue is a fixed one
 * with white on it: many terminals' own blue is too dark for dark text.
 */
const FILL: Record<WhereBadge['kind'], { code: string; c: Color }> = {
  local: { code: '38;5;231;48;5;25', c: 'blue' }, connected: { code: '30;46', c: 'cyan' }, server: { code: '30;45', c: 'magenta' },
};

/** The badge as one cell run: filled with colour, or in brackets of the same width without it. */
export function badgeSeg(badge: Pick<WhereBadge, 'kind'>, label: string): HeaderRow[number] {
  const { code, c } = FILL[badge.kind];
  return coloring() ? { t: ` ${label} `, c, ansi: `\u001b[${code}m ${label} \u001b[0m` } : { t: `[${label}]`, c };
}

export interface HeaderFacts {
  status: (Pick<StatusView, 'root'> & Partial<Pick<StatusView, 'git'>>) | null;
  where: WhereBadge;
  scope?: string;
  theme?: Theme;
  /** A newer version of the product. */
  update?: string;
  /** The clock button, for somebody who works for a company here. */
  clock?: string;
}

const cut = (t: string, w: number): string => (t.length > w ? `${t.slice(0, Math.max(0, w - 1))}…` : t);

/** The clock button: what a click does, and for how long the open session has run. */
export const clockLabel = (openMinutes?: number): string => (openMinutes === undefined ? 'Clock in' : `Clock out ${Math.floor(openMinutes / 60)}h ${String(openMinutes % 60).padStart(2, '0')}m`);

export const updateLabel = (version: string): string => `Update ${version}`;

export function headerRow({ status: s, where, scope = '', theme = 'system', update, clock }: HeaderFacts, width: number): HeaderRow {
  const right: HeaderRow = [...(clock ? [{ t: clock, c: clock === clockLabel() ? 'cyan' as const : 'green' as const }, { t: '   ', c: 'gray' as const }] : []), ...(update ? [{ t: updateLabel(update), c: 'yellow' as const }, { t: '   ', c: 'gray' as const }] : []), { t: SEARCH_LABEL, c: 'gray' }, { t: '   ', c: 'gray' }, { t: WEB_LABEL, c: 'cyan' }, { t: '   ', c: 'gray' }, { t: themeLabel(theme), c: 'gray' }, { t: ' ', c: 'gray' }];
  const size = (row: HeaderRow): number => row.reduce((n, x) => n + x.t.length, 0);
  const git = s?.git;
  const facts: { t: string; c: Color }[] = s ? [
    { t: s.root.split(/[\\/]/).filter(Boolean).at(-1) ?? s.root, c: 'white' },
    ...(git?.branch ? [{ t: git.branch, c: 'gray' as const }] : []),
    ...(git ? [{ t: git.total ? `${git.total} changed` : 'no changes', c: git.total ? 'yellow' as const : 'darkgray' as const }] : []),
    ...(scope ? [{ t: `scope ${scope}`, c: 'cyan' as const }] : []),
  ] : [];
  // The links must stay clickable, so the badge says less and the facts are shortened before a link gives way.
  for (const label of [where.label, where.short]) {
    const left: HeaderRow = [{ t: ` ${PRODUCT}  `, c: 'cyan' }, badgeSeg(where, label), { t: '  ', c: 'gray' }];
    let room = width - size(left) - size(right) - 2;
    if (room < 24 && label !== where.short) continue;
    const shown: HeaderRow = [];
    facts.forEach((f, i) => {
      const sep = shown.length ? ' · ' : '';
      const later = facts.slice(i + 1).reduce((n, x) => n + Math.min(12, x.t.length) + 3, 0);
      const t = cut(f.t, Math.max(8, room - sep.length - later));
      if (sep.length + t.length > room) return;
      shown.push(...(sep ? [{ t: sep, c: 'darkgray' as const }] : []), { t, c: f.c });
      room -= sep.length + t.length;
    });
    const row = [...left, ...shown];
    const gap = width - size(row) - size(right);
    if (gap >= 0) return [...row, { t: ' '.repeat(gap), c: 'gray' }, ...right];
  }
  // Narrower than the links need: the badge, then what fits.
  const row: HeaderRow = [badgeSeg(where, where.short), { t: ' ', c: 'gray' }];
  for (const label of [...(clock ? [clock] : []), WEB_LABEL, themeLabel(theme)]) if (size(row) + label.length + 1 <= width) row.push({ t: `${label} `, c: 'cyan' });
  return row;
}
