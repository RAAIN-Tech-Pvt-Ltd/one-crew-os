/**
 * The Inbox tab, the first screen: what the roles found that waits for the person, then what is wrong, what is running,
 * and the commands that fit that state. Pure: the deck draws the rows it returns.
 */
import { relative } from 'node:path';
import type { StatusView } from '../core/protocol.ts';
import type { Color } from './ansi.ts';
import { age, stateText } from './format.ts';
import { fixLine, hintsFor } from './hints.ts';
import { table, type Action, type Hit, type Seg } from './table.ts';
import { workTable } from './workview.ts';
import type { JobsKpi } from '../core/schedule/overview.ts';
import { dayCommands, dayLine, type DayAnswer } from '../core/company/day.ts';

/** Where the work stands: open items and the latest commits. */
export interface Overview {
  tasks?: { id: string; title: string; status: string }[];
  commits?: { hash: string; date: string; subject: string }[];
  /** The automations' numbers, shown under what needs you. */
  automations?: JobsKpi;
  /** The open Inbox items, most severe first, as `onecrew inbox` lists them. */
  inbox?: InboxLine[];
  /** Why the Inbox could not be read; shown in its place rather than an empty Inbox. */
  inboxError?: string;
  /** The person's own working day, for somebody who works for a company here. */
  day?: DayAnswer | undefined;
  /** The repository has never been set up, so its standards, rules and companions are off. */
  notSetUp?: boolean;
}

/** One open Inbox item. Its title is a role's text about what it read: shown cut to a line, never acted on. */
export interface InboxLine { id: string; severity: string; kind: string; role: string; title: string }

/** How many Inbox items the first screen lists before pointing to `inbox` for the rest. */
export const INBOX_SHOWN = 8;

export interface HomeRow { text: string; color: Color; segs?: Seg[]; hits?: Hit[]; rule?: boolean; /** A click on this row opens the project's tab. */ project?: string }

/** `projects` is what the Projects tab shows while no project has a tab of its own. */
export type HomeView = 'overview' | 'projects';

type Kind = 'failed' | 'running' | 'stopped';

/** What to try next, from the state alone: at most three lines, the most urgent first. */
export function trySuggestions(s: Pick<StatusView, 'projects' | 'entries' | 'git'>, accounts: { provider: string }[] = []): [string, string][] {
  const out: [string, string][] = [];
  const state = (name: string) => s.entries.find((e) => e.name === name);
  const failed = s.projects.filter((p) => { const e = state(p.name); return e?.state === 'lost' || (e?.state === 'exited' && e.exitCode !== 0); });
  const running = s.projects.filter((p) => state(p.name)?.state === 'running');
  if (!s.projects.length) out.push(['setup', 'choose your projects and tools; nothing is configured yet']);
  for (const p of failed.slice(0, 2)) out.push([`logs ${p.name}`, `${p.name} stopped with an error; read why, then start ${p.name}`]);
  if (s.projects.length && !running.length && !failed.length) out.push(['start', 'run your default projects']);
  if (running.length) out.push(['status', `${running.length} running; see their state and last output`]);
  if (s.git && s.git.total > 0) out.push(['git status', `${s.git.total} changed file(s) not committed`]);
  if (!accounts.length && s.projects.length) out.push(['setup', 'add a coding agent so you can open one here']);
  return out.slice(0, 3);
}

/**
 * Hints joined with a dot, dropping the last ones until the line fits the screen, so a narrow window shows fewer hints
 * rather than a hint cut in the middle. The first part always stays.
 */
export function fitParts(parts: string[], width: number, sep = '   ·   '): string {
  let kept = parts.slice();
  while (kept.length > 1 && kept.join(sep).length > width) kept = kept.slice(0, -1);
  return kept.join(sep);
}

export function homeRows(s: StatusView, accounts: { id: string; provider: string }[] = [], next: { id: string; title: string } | null = null, overview: Overview = {}, view: HomeView = 'overview', waiting: string[] = [], width = 100, local: { host: string; models: { name: string }[] } | null = null): HomeRow[] {
  const projects = s.projects.map((p) => {
    const e = s.entries.find((x) => x.name === p.name);
    const kind: Kind = e?.state === 'running' ? 'running' : e?.state === 'lost' || (e?.state === 'exited' && e.exitCode !== 0) ? 'failed' : 'stopped';
    return { p, e, kind };
  });
  const count = (kind: Kind) => projects.filter((x) => x.kind === kind).length;
  const order: Kind[] = ['failed', 'running', 'stopped'];
  const wide = Math.max(8, ...s.projects.map((p) => p.name.length)) + 2;
  // Titles and commit subjects are other people's text: shown cut to a line, never acted on.
  const clean = (t: string) => t.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 96);
  const gap: HomeRow = { text: '', color: 'gray' };
  const title = (text: string): HomeRow => ({ text, color: 'cyan' });
  const projectRows = (kinds: Kind[]): HomeRow[] => {
    const shown = [...projects].filter((x) => kinds.includes(x.kind)).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    const act = (verb: string, name: string, run = true): Action => ({ label: verb, command: `${verb} ${name}`, ...(run ? { run: true } : {}) });
    const rows = table([{ head: 'PROJECT', width: wide + 2 }, { head: 'STATE', width: 24 }, { head: 'DETAIL' }], shown.map(({ p, e, kind }) => {
      const mark = kind === 'failed' ? '✗' : kind === 'running' ? '●' : '○';
      // A stopped project says where it lives, so the column is never empty and two similar names can be told apart.
      const top = s.projects.reduce((a, b) => (b.dir.length < a.length ? b.dir : a), p.dir);
      const where = p.dir === top ? 'the repository root' : relative(top, p.dir).replace(/\\/g, '/') || p.dirName;
      const detail = kind === 'running' ? `up ${age(e!.startedAt)}` : kind === 'failed' ? e!.note ?? e!.tail.at(-1) ?? '' : p.gitChanged ? `${p.gitChanged} changed · ${where}` : where;
      const color = kind === 'failed' ? 'red' as const : kind === 'running' ? 'green' as const : 'gray' as const;
      return { color, cells: [`${mark} ${p.name}`, e ? stateText(e) : 'stopped', detail], actions: kind === 'running' ? [act('logs', p.name), act('restart', p.name), act('stop', p.name)] : kind === 'failed' ? [act('logs', p.name), act('start', p.name)] : [act('start', p.name)] };
    }), width);
    return rows.map((r, i): HomeRow => ({ ...r, ...(i ? { project: shown[i - 1]!.p.name } : {}) }));
  };
  const tasks = [...(next ? [{ ...next, status: 'next' }] : []), ...(overview.tasks ?? []).filter((t) => t.id !== next?.id)];
  const ordered = [...tasks.filter((t) => t.status !== 'ready'), ...tasks.filter((t) => t.status === 'ready')];
  const workRows = (n: number): HomeRow[] => workTable(ordered.slice(0, n).map((t) => ({ ...t, title: clean(t.title) })), width);
  // A command with a <placeholder> is put in the input up to it, for the person to finish.
  const commandRows = (list: [string, string][], ready: (c: string) => boolean = () => false): HomeRow[] => table([{ head: 'COMMAND', width: 24 }, { head: 'WHAT IT DOES' }],
    list.map(([c, d]) => ({ cells: [c, d], actions: [ready(c) ? { label: 'run', command: c, run: true } : { label: 'use', command: c.replace(/<.*$/, '') }], command: c.replace(/<.*$/, '') })), width);
  const fixes = projects.filter((x) => x.kind === 'failed').map((x): HomeRow => ({ text: `  fix ${x.p.name}:  ${x.e?.note ? `${x.e.note}.  ` : ''}${fixLine(hintsFor(x.e, x.p.name))}`, color: 'yellow' }));

  const summary: HomeRow = { text: `${count('running')} running   ${count('failed')} failed   ${count('stopped')} stopped`, color: count('failed') ? 'red' : 'green' };
  if (view === 'projects') return [ summary, gap, title(`Projects (${s.projects.length}); click one, or: use <project>`), ...projectRows(order), ...(fixes.length ? [gap, ...fixes] : [])];
  // The counts are in the brand bar and the project list is on the Projects tab; the Inbox keeps what needs doing.
  const items = overview.inbox ?? [];
  const tone = (severity: string): Color => (severity === 'critical' || severity === 'high' ? 'red' : severity === 'medium' ? 'yellow' : 'gray');
  const inboxRows: HomeRow[] = overview.inboxError
    ? [{ text: `The Inbox could not be read: ${clean(overview.inboxError)}`, color: 'red' }, gap]
    : items.length
      ? [title(`Inbox: ${items.length} item${items.length === 1 ? '' : 's'} for you`),
        ...table([{ head: 'ITEM', width: 6 }, { head: 'SEVERITY', width: 9 }, { head: 'ROLE', width: 18 }, { head: 'WHAT' }],
          items.slice(0, INBOX_SHOWN).map((i) => ({ color: tone(i.severity), cells: [i.id, i.severity, i.role, clean(i.title)], actions: [{ label: 'show', command: `inbox show ${i.id}`, run: true }] })), width),
        { text: `  ${fitParts([...(items.length > INBOX_SHOWN ? [`${items.length - INBOX_SHOWN} more: inbox`] : []), 'inbox approve <item> acts', 'inbox reject <item> --reason "<why>" dismisses', 'inbox pause <item> stops it coming back for a week'], width - 3)}`, color: 'darkgray' },
        gap]
      : [];
  // Said in the deck too: the notice printed before it opened is hidden behind it, and gone once the screen clears.
  const setupRows: HomeRow[] = overview.notSetUp ? [{ text: fitParts(['This repository is not set up yet, so standards, rules and companions are off', 'setup walks you through it', 'init takes the defaults'], width - 1), color: 'yellow' }, gap] : [];
  const day = overview.day;
  const dayRows: HomeRow[] = !day ? [] : 'problem' in day ? [title('Your day'), { text: `  ${clean(day.problem)}`, color: 'yellow' }, gap]
    : [title(fitParts([`Your day: ${dayLine(day.day)}`], width - 1)), ...commandRows([...dayCommands(day.day), ['next', 'what to do next, and why'], ['history', 'find a past chat with an agent']], (c) => !c.includes('<')), gap];
  const rows: HomeRow[] = [...setupRows, ...inboxRows, ...waiting.map((w): HomeRow => ({ text: `  ${w}`, color: 'yellow', project: 'agents' })), ...fixes];
  if (rows.length === setupRows.length) rows.push({ text: 'Nothing needs you right now. Roles you turn on report here: role list', color: 'green' });
  // What a person does most days comes before everything that can wait.
  if (dayRows.length) rows.splice(setupRows.length, 0, ...dayRows);
  const k = overview.automations;
  if (k && !k.total) rows.push(gap, title('Automations'), { text: '  No automations yet   ·   open Work > Scheduled jobs to start one from a template ›', color: 'gray', project: '+jobs' });
  if (k?.total) rows.push(gap, title('Automations'), { text: `  ${k.total} job${k.total === 1 ? '' : 's'}  ·  ${k.working} working  ·  ${k.waiting} waiting  ·  ${k.held} held back  ·  ${k.failed} failed  ·  ${k.paused} paused${k.notices ? `  ·  ${k.notices} new notice${k.notices === 1 ? '' : 's'}: schedule notices` : ''}  ·  Work > Scheduled jobs ›`, color: k.failed ? 'red' : k.working + k.waiting ? 'cyan' : 'gray', project: '+jobs' });
  if (ordered.length) rows.push(gap, title('Next work'), ...workRows(5), { text: `  more in Work${ordered.length > 5 ? ` (${ordered.length - 5} more)` : ''} ›`, color: 'cyan', project: '+tasks' });
  const ollamaBit = local ? `   ·   ollama local: ${local.models.length} model${local.models.length === 1 ? '' : 's'}` : '';
  rows.push(gap, title(fitParts(accounts.length ? [`Coding agents: ${accounts.map((a) => `${a.id} (${a.provider})`).join(', ')}${ollamaBit}`, 'account login <name>', 'account add'] : [`No coding agent account yet${ollamaBit}`, 'account add'], width - 1)));
  const tryNext = trySuggestions(s, accounts);
  if (tryNext.length) rows.push(gap, title('Try next'), ...commandRows(tryNext));
  return rows;
}
