/**
 * The Context sub-tab of Agents: the shared context every session is told, as it is now, and every session of the
 * repository, from any provider or account, which can be carried on with a click. Pure: the deck draws the rows.
 */
import { lastExchange, workspaceContext } from '../core/agentpane/context.ts';
import { sized, type AccountLoad } from '../core/agentpane/loaded.ts';
import type { RuleView } from '../core/agentpane/rules-cli.ts';
import type { PaneStore } from '../core/agentpane/sessions.ts';
import type { ReportRow } from './reportview.ts';
import { table } from './table.ts';

const cut = (t: string, w: number): string => (t.length > w ? `${t.slice(0, Math.max(0, w - 1))}…` : t);

/** Breaks a sentence at spaces so it fits the width. */
function wrap(text: string, w: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && line.length + 1 + word.length > w) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  return line ? [...lines, line] : lines;
}

const INTRO = 'One context for the whole repository. Every agent and session is told it, whatever its provider or account, and what changed in it since. Nothing is handed from one session to another by hand.';

/** Every connected account and what it has loaded and used. */
function loadRows(loads: readonly AccountLoad[], w: number): ReportRow[] {
  return [
    { text: '', color: 'gray' },
    { text: `Accounts (${loads.length})`, color: 'cyan' },
    ...loads.flatMap((a): ReportRow[] => [
      { text: `  ${a.id}`, color: 'green' },
      ...a.facts.map(([name, value]): ReportRow => ({ text: cut(`    ${name.padEnd(10)} ${value}`, w), color: name ? 'gray' : 'darkgray' })),
    ]),
    ...(loads.length ? [] : [{ text: '  none connected', color: 'darkgray' } as const]),
  ];
}

/** `changes` is the uncommitted files, read beforehand so drawing never waits for git. */
/** The person's own rules, apart from the shared context: a rule is an instruction, the context is information. */
export function ruleRows(views: readonly RuleView[], w: number): ReportRow[] {
  const rows: ReportRow[] = [{ text: '', color: 'gray' }, { text: `Your rules (${views.length})${views.length ? '   click one to turn it on or off' : ''}`, color: 'cyan' }];
  if (!views.length) return [...rows, { text: '  none yet: rules add "<text>" gives your agents a rule of yours, kept outside the repository', color: 'darkgray' }];
  for (const v of views) {
    rows.push({ text: cut(`  ${v.id.padEnd(5)} ${v.state.padEnd(8)} ${v.text}`, w), color: v.state === 'on' ? 'green' : 'darkgray', ...(v.switch ? { command: v.switch } : {}) });
    rows.push({ text: cut(`        ${v.reach}${v.sets.length ? `; set ${v.sets.join(', ')}` : ''}${v.until ? `  ${v.until}` : ''}`, w), color: 'darkgray', ...(v.switch ? { command: v.switch } : {}) });
  }
  return rows;
}

export function contextRows(store: PaneStore, width: number, running: string[] = [], account?: string, o: { loads?: readonly AccountLoad[]; changes?: string; rules?: readonly RuleView[] } = {}): ReportRow[] {
  const w = Math.max(30, width);
  const sessions = store.list().filter((s) => store.used(s));
  const ctx = workspaceContext(store, { running, changes: o.changes });
  const rows: ReportRow[] = [
    ...wrap(INTRO, w).map((text): ReportRow => ({ text, color: 'gray' })),
    { text: `Shared context sent to a new session: ${sized(Buffer.byteLength(ctx.text))}`, color: 'gray' },
    ...ctx.parts.map((p): ReportRow => ({ text: cut(`  ${p.title.padEnd(28)} ${sized(Buffer.byteLength(p.text))}`, w), color: 'darkgray' })),
    ...(o.loads ? loadRows(o.loads, w) : []),
    { text: '', color: 'gray' },
    { text: `Sessions (${sessions.length})${account ? `   click one to carry it on in ${account}` : ''}`, color: 'cyan' },
  ];
  if (sessions.length) rows.push(...table(
    [{ head: 'SESSION', width: 7 }, { head: 'STATE', width: 8 }, { head: 'AGENT', width: 16 }, { head: 'TITLE' }],
    [...sessions].reverse().map((s) => {
      const { asked } = lastExchange(store, s.id);
      const state = running.includes(`agent:${s.id}`) ? 'working' : asked ? 'idle' : 'new';
      return { cells: [s.id, { t: state, c: state === 'working' ? 'green' as const : 'gray' as const }, `${s.provider} · ${s.account}`, s.title], actions: [{ label: 'continue', command: `continue ${s.id}` }], command: `continue ${s.id}` };
    }),
    w,
  ));
  if (!sessions.length) rows.push({ text: '  none yet: open an account and ask something', color: 'darkgray' });
  for (const part of ctx.parts.filter((p) => p.id !== 'sessions')) {
    rows.push({ text: '', color: 'gray' }, { text: part.title, color: 'cyan' });
    for (const line of part.text.split('\n').slice(0, 14)) rows.push({ text: cut(`  ${line}`, w), color: 'gray' });
    if (part.text.split('\n').length > 14) rows.push({ text: '  …', color: 'darkgray' });
  }
  if (!ctx.parts.some((p) => p.id === 'notes')) rows.push({ text: '', color: 'gray' }, { text: 'Notes for every agent', color: 'cyan' }, { text: '  none yet: note <text> tells every agent and session', color: 'darkgray' });
  if (o.rules) rows.push(...ruleRows(o.rules, w));
  return rows;
}
