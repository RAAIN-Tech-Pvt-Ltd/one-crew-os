/**
 * Ctrl+K: one search over everything a person can go to or run: places, sessions, projects, tasks and commands. The web
 * app has the same search on the same key. Pure: the deck supplies the items and does what the chosen one says.
 */
import type { Color } from './ansi.ts';
import { cell } from './format.ts';

export type FoundKind = 'place' | 'session' | 'project' | 'task' | 'command';
export interface Findable {
  kind: FoundKind;
  label: string;
  detail?: string;
  /** Words it is also found by. */
  words?: string;
  /** Goes there. Without it, `fill` is put in the input for the person to finish. */
  open?: () => void;
  fill?: string;
}

const NAMES: Record<FoundKind, string> = { place: 'Go to', session: 'Session', project: 'Project', task: 'Task', command: 'Command' };

/** What fits the typed words, the best first: a name that starts with them, then one that holds them, then the rest. */
export function findItems(items: readonly Findable[], typed: string): Findable[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  // With nothing typed the commands are left out: there are hundreds, and a place is what is wanted.
  if (!words.length) return items.filter((x) => x.kind !== 'command');
  const whole = words.join(' ');
  const rank = (x: Findable): number => {
    const label = x.label.toLowerCase();
    const all = `${label} ${x.detail ?? ''} ${x.words ?? ''}`.toLowerCase();
    if (!words.every((w) => all.includes(w))) return -1;
    if (label === whole) return 0;
    if (label.startsWith(whole)) return 1;
    if (label.split(/[^a-z0-9]+/).some((p) => p.startsWith(words[0]!))) return 2;
    return label.includes(whole) ? 3 : 4;
  };
  return items.map((x, i) => ({ x, i, r: rank(x) })).filter((x) => x.r >= 0).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.x);
}

export interface FinderRow { segs: { t: string; c: Color }[]; at?: number }

/** The search as rows: what was typed, the matches with the chosen one marked, and the keys. */
export function finderRows(found: readonly Findable[], typed: string, at: number, width: number, height: number): FinderRow[] {
  const room = Math.max(1, height - 3);
  const first = Math.max(0, Math.min(at - Math.floor(room / 2), found.length - room));
  const rows: FinderRow[] = [
    { segs: [{ t: ' Search  ', c: 'cyan' }, { t: typed || 'a place, session, project, task or command', c: typed ? 'white' : 'darkgray' }] },
    { segs: [{ t: '─'.repeat(width), c: 'darkgray' }] },
  ];
  const wide = Math.min(44, Math.floor(width / 2));
  found.slice(first, first + room).forEach((x, i) => {
    const on = first + i === at;
    rows.push({ at: first + i, segs: [
      { t: ` ${on ? '▸' : ' '} ${NAMES[x.kind].padEnd(9)}`, c: on ? 'cyan' : 'darkgray' },
      { t: `${cell(x.label, wide)}  `, c: on ? 'cyan' : 'gray' },
      { t: cell(x.detail ?? '', Math.max(0, width - wide - 14)), c: 'darkgray' },
    ] });
  });
  if (!found.length) rows.push({ segs: [{ t: ' Nothing matches. Esc closes the search.', c: 'gray' }] });
  while (rows.length < height - 1) rows.push({ segs: [] });
  rows.push({ segs: [{ t: ` ↑↓ choose  ·  Enter opens  ·  Esc closes  ·  ${found.length} found`, c: 'darkgray' }] });
  return rows.slice(0, height);
}
