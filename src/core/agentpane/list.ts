/** The list of sessions beside a conversation: who needs the person first, then what runs, then the rest by age. */
import { displayWidth, type Color } from '../../ui/ansi.ts';

export type Place = 'asks' | 'works' | 'recent' | 'outside';
export interface ListedSession {
  id: string; account: string; icon: string; title: string; at: number; place: Place;
  /** What it asks for, or the step it is on. */
  now?: string;
  failed?: boolean;
  open?: boolean;
  /** The outside conversation it carries on. */
  adopted?: string;
}
export interface ListedOutside { id: string; account: string; icon: string; title: string; at: number; /** Its folder, when it belongs to another project. */ elsewhere?: string }

/** One row of a pane beside the conversation, and what a click on it opens. */
export interface Cell { t: string; c: Color; bold?: boolean; session?: string; account?: string; sub?: number; action?: string; /** The row ends in a cross that asks to delete this: a session's id, or `outside:` and a conversation's. */ drop?: string }

/** How long ago, in as few letters as say it. */
export function shortAge(at: number, now: number): string {
  const m = Math.max(0, Math.floor((now - at) / 60_000));
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : m < 10_080 ? `${Math.floor(m / 1440)}d` : `${Math.floor(m / 10_080)}w`;
}

/** Exactly `w` columns: a title may hold wide characters, or line breaks that would push the rows of the screen apart. */
function fit(raw: string, w: number): string {
  const t = raw.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' '), wide = displayWidth(t);
  if (wide <= w) return t + ' '.repeat(w - wide);
  let kept = '', used = 0;
  for (const ch of t) { const n = displayWidth(ch); if (used + n > w - 1) break; kept += ch; used += n; }
  return `${kept}…${' '.repeat(Math.max(0, w - used - 1))}`;
}
const HEADS: [Exclude<Place, 'outside'>, string, Color][] = [['asks', 'NEEDS YOU', 'yellow'], ['works', 'WORKING', 'green'], ['recent', 'RECENT', 'darkgray']];

/** The sessions in the order the list shows them, which is the order the keys walk. */
export function inOrder(sessions: readonly ListedSession[]): ListedSession[] {
  return HEADS.flatMap(([place]) => sessions.filter((s) => s.place === place).sort((a, b) => b.at - a.at));
}

export function sessionCells(sessions: readonly ListedSession[], outside: readonly ListedOutside[], width: number, o: { now: number; folded: boolean; fresh: boolean; /** What was asked to be deleted and waits for a yes. */ doomed?: string; /** The accounts a session can start with, listed while the person chooses one. */ accounts?: readonly { id: string; icon: string; name: string; here?: boolean; signedOut?: boolean }[]; choosing?: boolean }): Cell[] {
  const sure = (id: string, words: string): Cell[] => (o.doomed === id ? [{ t: fit(`   ${words}`, width), c: 'red', bold: true, action: 'delete' }, { t: fit('   no, keep it', width), c: 'gray', action: 'keep' }] : []);
  const line = (s: ListedSession): Cell[] => {
    const age = shortAge(s.at, o.now);
    const to = { session: s.id, account: s.account };
    const c: Color = s.open ? 'cyan' : s.failed ? 'red' : s.place === 'asks' ? 'yellow' : 'gray';
    return [
      { t: `${s.open ? '▌' : ' '}${s.failed ? '✗' : s.icon} ${fit(s.title, width - age.length - 6)} ${age}${s.place === 'works' || s.place === 'asks' ? '  ' : ' ×'}`, c, bold: Boolean(s.open), ...to, ...(s.place === 'works' || s.place === 'asks' ? {} : { drop: s.id }) },
      ...sure(s.id, 'yes, delete it'),
      ...(s.now ? [{ t: fit(`   ${s.now}`, width), c: 'darkgray' as const, ...to }] : []),
    ];
  };
  const who = o.accounts ?? [], one = who.length === 1 ? ` · ${who[0]!.name}` : who.length > 1 ? (o.choosing ? ' with:' : ' ▾') : '';
  const out: Cell[] = [{ t: fit(`${o.fresh ? '▌' : ' '}+ New session${one}`, width), c: 'cyan', bold: o.fresh || Boolean(o.choosing), action: 'new' }];
  if (o.choosing) out.push(...[...who].sort((a, b) => Number(Boolean(b.here)) - Number(Boolean(a.here))).map((a): Cell => ({ t: fit(`   ${a.icon} ${a.name}${a.signedOut ? ' (sign in)' : ''}`, width), c: a.signedOut ? 'darkgray' : 'cyan', action: `new:${a.id}` })));
  const ordered = inOrder(sessions);
  for (const [place, title, c] of HEADS) {
    const mine = ordered.filter((s) => s.place === place);
    if (mine.length) out.push({ t: '', c: 'gray' }, { t: `${title} ${mine.length}`, c, bold: true }, ...mine.flatMap(line));
  }
  if (!ordered.length) out.push({ t: '', c: 'gray' }, { t: fit(' No session yet. Type a request', width), c: 'darkgray' }, { t: fit(' below and it is listed here.', width), c: 'darkgray' });
  if (outside.length) {
    // One that is open here stays in its place in this group, and is shown while the group is folded.
    const held = new Map(sessions.filter((s) => s.place === 'outside').map((s) => [s.adopted, s]));
    out.push({ t: '', c: 'gray' }, { t: `${o.folded ? '▸' : '▾'} Outside OneCrew (${outside.length})`, c: 'darkgray', bold: true, action: 'fold-outside' });
    out.push(...outside.flatMap((x) => {
      const s = held.get(x.id);
      if (s?.open) return line(s);
      if (o.folded) return [];
      const age = shortAge(x.at, o.now);
      return [{ t: ` ${x.icon} ${fit(x.elsewhere ? `${x.title.slice(0, 16)} · ${x.elsewhere}` : x.title, width - age.length - 6)} ${age} ×`, c: 'darkgray' as const, account: x.account, action: `outside:${x.id}`, drop: `outside:${x.id}` }, ...sure(`outside:${x.id}`, 'yes, take it off the list')];
    }));
  }
  return out;
}

/** The rows of a list that fit, from `top`, with what is out of sight counted at its ends. */
export function windowed(cells: readonly Cell[], height: number, top: number, width: number): { cells: Cell[]; top: number } {
  const most = Math.max(0, cells.length - height);
  const from = Math.max(0, Math.min(most, top));
  const shown = cells.slice(from, from + height);
  if (from > 0) shown[0] = { t: fit(` ↑ ${from + 1} more`, width), c: 'darkgray' };
  if (from < most && shown.length > 1) shown[shown.length - 1] = { t: fit(` ↓ ${cells.length - from - height + 1} more`, width), c: 'darkgray' };
  return { cells: shown, top: from };
}
