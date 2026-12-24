/**
 * The brand header above the tab bar, three rows in three columns: the logo with the product, its version and company
 * on the left; the status in the middle; the workspace, branch and plan on the right. A small screen gets one line.
 */
import type { StatusView } from '../core/protocol.ts';
import type { Color } from './ansi.ts';
import { coloring, paint } from './ansi.ts';
import { COMPANY, COMPANY_SITE, linkSite, linkUpgrade, PRODUCT, TAGLINE, UPGRADE_URL } from './brand.ts';
import { MARK_COLUMNS, markCell } from './mark.ts';
import type { JobsKpi } from '../core/schedule/overview.ts';
import type { Theme } from './theme.ts';

/** `t` is what the cells hold; `ansi`, when set, is the same cells with their own colours. */
export type HeaderRow = { t: string; c: Color; ansi?: string }[];

export const HEADER_ROWS = 3;

/** Clicking it, or typing ui open, opens the web version in the browser. */
export const WEB_LABEL = 'open web ↗';

/**
 * Beside it: switches system, dark and light. Each theme has its own mark and names itself, so a click always shows a
 * change, even where `system` and `dark` paint the same colours.
 */
export const THEME_MARKS: Record<Theme, string> = { system: '◐', dark: '●', light: '○' };
export const themeLabel = (theme: Theme): string => `${THEME_MARKS[theme]} ${theme}`;
/** The label while the theme is `system`, the default. */
export const THEME_LABEL = themeLabel('system');

/** Where a label is on screen, 1 based and inclusive, as a mouse click reports it. */
export function labelAt(rows: HeaderRow[], label: string): { y: number; from: number; to: number } | null {
  for (const [i, row] of rows.entries()) {
    const at = row.map((c) => c.t).join('').indexOf(label);
    if (at >= 0) return { y: i + 1, from: at + 1, to: at + label.length };
  }
  return null;
}

export const webLinkAt = (rows: HeaderRow[]) => labelAt(rows, WEB_LABEL);

/** `logoColumns` is the room left empty for the logo image, drawn over it; zero draws the logo in text cells. */
export function headerRows(s: (Pick<StatusView, 'root' | 'git' | 'daemon'> & Partial<Pick<StatusView, 'projects' | 'entries'>>) | null, width: number, height: number, plan = '', logoColumns = 0, jobs?: JobsKpi, scope = '', theme: Theme = 'system'): HeaderRow[] {
  const themeText = themeLabel(theme);
  const LINKS = `${WEB_LABEL}  ${themeText}`;
  const version = s?.daemon.version ? `v${s.daemon.version}` : '';
  const workspace = s ? s.root.split(/[\\/]/).filter(Boolean).at(-1) ?? s.root : '';
  const branch = s?.git?.branch ?? '';
  if (height < 16 || width < 60) return [[{ t: ` ${PRODUCT} `, c: 'cyan' }, { t: [version, workspace, branch, scope ? `scope ${scope}` : ''].filter(Boolean).join('  '), c: 'darkgray' }, { t: `  ${LINKS}`, c: 'cyan' }]];

  const lead = (row: number): HeaderRow => (logoColumns ? [{ t: ' '.repeat(logoColumns + 2), c: 'gray' }] : [{ t: ' ', c: 'gray' }, markCell(row), { t: ' ', c: 'gray' }]);
  const leadWidth = logoColumns ? logoColumns + 2 : MARK_COLUMNS + 2;
  const company = COMPANY ? `by ${COMPANY}${COMPANY_SITE ? ` (${COMPANY_SITE})` : ''}` : '';
  // On a narrower screen the line saying what the product is gives its room to the projects.
  const left: [string, Color][] = [[`${PRODUCT}  ${version}`.trim(), 'green'], [width >= 130 ? TAGLINE : '', 'gray'], [company, 'darkgray']];
  const right: [string, Color][] = [[workspace ? `repo: ${workspace}` : '', 'cyan'], [branch ? `branch: ${branch}` : '', 'cyan'], [scope ? `scope: ${scope}${plan ? `  ${plan}` : ''}` : plan, scope ? 'cyan' : 'yellow']];

  const running = s?.entries?.filter((e) => e.kind !== 'job' && e.state === 'running').length ?? 0;
  const failed = s?.entries?.filter((e) => e.kind !== 'job' && (e.state === 'lost' || (e.state === 'exited' && e.exitCode !== 0))).length ?? 0;
  const total = s?.projects?.length ?? 0;
  const stopped = Math.max(0, total - running - failed);

  type Cell = [string, Color];
  type Column = { name: 'projects' | 'git' | 'jobs' | 'links'; full: Cell[]; short: Cell[] };
  // One column for each kind of fact, each starting with its own name, so no count is mistaken for another kind's:
  // the projects, git, the automations, and the two links. Added in this order while they fit.
  const columns: Column[] = [];
  if (s?.git) {
    columns.push({
      name: 'projects',
      full: [[`projects: ${total}`, 'green'], [`${running} running   ${failed} failed`, failed ? 'red' : 'gray'], [`${stopped} stopped`, 'gray']],
      short: [[`projects ${total}`, 'green'], [`${running} up`, 'gray'], [`${failed} failed`, failed ? 'red' : 'gray']],
    });
    columns.push({
      name: 'git',
      full: [[`git: ${s.git.total} changed`, s.git.total ? 'yellow' : 'gray'], [`${s.git.ahead} ahead`, 'gray'], [`${s.git.behind} behind`, 'gray']],
      short: [[`git ${s.git.total} changed`, s.git.total ? 'yellow' : 'gray'], [`+${s.git.ahead} -${s.git.behind}`, 'gray'], ['', 'gray']],
    });
    if (jobs) {
      const on = jobs.working + jobs.waiting;
      const none: Cell[] = [['jobs: none yet', 'gray'], ['Work map > Jobs adds one', 'darkgray'], ['', 'gray']];
      columns.push(jobs.total
        ? {
          name: 'jobs' as const,
          full: [[`jobs: ${jobs.total}`, 'cyan'], [`${jobs.working} working   ${jobs.waiting} waiting`, on ? 'cyan' : 'gray'], [`${jobs.failed} failed   ${jobs.held} held back`, jobs.failed ? 'red' : 'gray']],
          short: [[`jobs ${jobs.total}`, 'cyan'], [`${on} on`, on ? 'cyan' : 'gray'], [`${jobs.failed} failed`, jobs.failed ? 'red' : 'gray']],
        }
        : { name: 'jobs' as const, full: none, short: [['no jobs', 'gray'], ['', 'gray'], ['', 'gray']] });
    }
    columns.push({ name: 'links', full: [[WEB_LABEL, 'cyan'], [themeText, 'cyan'], ['', 'gray']], short: [[WEB_LABEL, 'cyan'], [themeText, 'cyan'], ['', 'gray']] });
  } else if (s) {
    columns.push({ name: 'links', full: [['', 'gray'], ['', 'gray'], [LINKS, 'cyan']], short: [['', 'gray'], ['', 'gray'], [LINKS, 'cyan']] });
  }

  const widest = (cells: Cell[]) => Math.max(0, ...cells.map(([t]) => t.length));
  // The free plan says how to upgrade where that costs no other column its room; the plan text links there either way.
  const offer = plan && UPGRADE_URL && /free/i.test(plan) ? `${plan}  ↗ plan upgrade` : '';
  const leftWidth = widest(left);
  // A long branch or repository name is shortened rather than pushing the row past the terminal's edge.
  const room = width - leadWidth - leftWidth - 4;
  for (const cell of right) if (cell[0].length > room) cell[0] = `${cell[0].slice(0, Math.max(0, room - 1))}…`;
  const spent = (cols: Cell[][], rightCells: Cell[]) => leadWidth + leftWidth + cols.reduce((n, c) => n + widest(c) + 4, 0) + widest(rightCells) + 9;
  // The links must stay clickable: where the columns cannot be shown, they take the place of the plan.
  if (offer && s && spent(columns.filter((c) => c.name === 'projects' || c.name === 'links').map((c) => c.short), [[offer, 'yellow'], ...right]) <= width) right[2] = [offer, 'yellow'];
  // The projects come first, then the links (so the plan keeps its place), then git, then the jobs; they are drawn in the
  // order of `columns`. Each is given its full form where it fits, else its short one, else it is left out.
  const priority: Column['name'][] = ['projects', 'links', 'git', 'jobs'];
  const chosen = new Map<Column['name'], Cell[]>();
  for (const name of priority) {
    const col = columns.find((c) => c.name === name);
    if (!col) continue;
    const trial = (cells: Cell[]) => spent([...chosen.values(), cells], right) <= width;
    if (trial(col.full)) chosen.set(name, col.full);
    else if (trial(col.short)) chosen.set(name, col.short);
  }
  const shown: Cell[][] = columns.flatMap((c) => (chosen.has(c.name) ? [chosen.get(c.name)!] : []));
  const linksShown = shown.some((c) => c.some(([t]) => t === WEB_LABEL || t === LINKS));
  if (s && !linksShown) right[2] = [LINKS, 'cyan'];
  const rightWidth = widest(right);
  const block = shown.reduce((n, c) => n + widest(c) + 4, 0);
  const rightAt = width - rightWidth - 1;
  const firstAt = leadWidth + leftWidth + Math.max(1, Math.floor((rightAt - leadWidth - leftWidth - block) / 2));
  const starts: number[] = [];
  shown.reduce((at, c) => { starts.push(at); return at + widest(c) + 4; }, firstAt);

  return [0, 1, 2].map((i) => {
    const [text, color] = left[i]!;
    const linked = coloring() && COMPANY_SITE && text.includes(COMPANY_SITE) ? { ansi: linkSite(paint(text, color)) } : {};
    const row: HeaderRow = [...lead(i), { t: text, c: color, ...linked }];
    let used = leadWidth + text.length;
    const put = (at: number, cell: Cell) => {
      // The divider is put at its own column, so a symbol the terminal draws wider than one cell cannot push it out of line with the rows above and below.
      const gap = Math.max(1, at - used);
      at = used + gap;
      const upgrade = coloring() && cell[0] === right[2]![0] && plan && UPGRADE_URL ? { ansi: linkUpgrade(paint(cell[0], cell[1])) } : {};
      row.push({ t: ' '.repeat(gap), c: 'gray' }, { t: '│ ', c: 'darkgray', ...(coloring() ? { ansi: `[${at + 1}G${paint('│ ', 'darkgray')}` } : {}) }, { t: cell[0], c: cell[1], ...upgrade });
      used += gap + 2 + cell[0].length;
    };
    shown.forEach((c, k) => put(starts[k]!, c[i]!));
    put(rightAt - 2, right[i]!);
    return row;
  });
}
