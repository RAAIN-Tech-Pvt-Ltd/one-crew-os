/**
 * The Help tab: every command, searchable, the ones used most first. `help` opens it, narrowed to the tab it was
 * typed in. How often each command was typed is kept on this computer only, as names and counts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataHome } from '../core/paths.ts';
import { writeJsonAtomic } from '../core/state.ts';
import { EXAMPLES } from './examples.ts';

export type HelpScope = 'all' | 'git' | 'agents' | 'project' | 'work' | 'quality';
export interface Command { command: string; description: string; group?: string }

/** The order before anything has been used: what most people need first. */
const START_ORDER = ['start', 'stop', 'restart', 'status', 'use', 'logs', 'git', 'agent', 'account', 'up', 'deck', 'task', 'test', 'build', 'check', 'next', 'work', 'free', 'copy', 'folder', 'editor', 'terminal', 'projects', 'rename', 'reload', 'down', 'quit'];


export const verbOf = (command: string): string => command.split(/[\s|[<]/)[0] || command;

export function inScope(c: Command, scope: HelpScope): boolean {
  // Each tab's commands are its group of the help.
  const group = (c.group ?? '').toLowerCase();
  if (scope === 'all') return true;
  if (scope === 'project') return group.startsWith('projects');
  return group.startsWith(scope);
}

const usageFile = (home: string): string => join(home, 'command-usage.json');

export function readUsage(home: string = dataHome()): Record<string, number> {
  try { return JSON.parse(readFileSync(usageFile(home), 'utf8')) as Record<string, number>; } catch { return {}; }
}

/** Counts the command's name only: what followed it is never kept. */
export function countUse(line: string, known: readonly Command[], home: string = dataHome()): void {
  const verb = (line.trim().split(/\s+/)[0] ?? '').toLowerCase();
  if (!known.some((c) => verbOf(c.command) === verb)) return;
  const usage = readUsage(home);
  usage[verb] = (usage[verb] ?? 0) + 1;
  try { writeJsonAtomic(usageFile(home), usage); } catch { /* the order is a convenience; a read-only home loses only that */ }
}

/** Most used first; before use, the starting order; then as listed. */
export function ranked(commands: readonly Command[], usage: Record<string, number>, scope: HelpScope = 'all', search = ''): Command[] {
  const wanted = search.trim().toLowerCase();
  const start = (c: Command) => { const i = START_ORDER.indexOf(verbOf(c.command)); return i < 0 ? START_ORDER.length : i; };
  return commands
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => inScope(c, scope) && (!wanted || `${c.command} ${c.description}`.toLowerCase().includes(wanted)))
    .sort((a, b) => (usage[verbOf(b.c.command)] ?? 0) - (usage[verbOf(a.c.command)] ?? 0) || start(a.c) - start(b.c) || a.i - b.i)
    .map(({ c }) => c);
}

export interface CommandRow { text: string; color: 'cyan' | 'gray' | 'darkgray' | 'green' }

export function commandRows(list: readonly Command[], usage: Record<string, number>, scope: HelpScope, search: string, height: number, offset = 0, width = 100): CommandRow[] {
  const found = ranked(list, usage, scope, search);
  const lines = grouped(found, usage, width);
  const room = Math.max(1, height - 2);
  const top = Math.max(0, Math.min(offset, lines.length - room));
  const shown = lines.slice(top, top + room);
  // A page that starts inside a group still says which one it is.
  if (top > 0 && shown[0] && shown[0].color !== 'cyan') shown[0] = { text: ` ${lines.slice(0, top).reverse().find((l) => l.color === 'cyan')!.text.trim()} (continued)`, color: 'cyan' };
  return [
    { text: ` ${scope === 'all' ? 'All commands' : `${scope} commands (help all shows every command)`} by group, most used first · ${found.length} found${lines.length > room ? ' · ↑↓ or PageUp/PageDown' : ''}`, color: 'darkgray' },
    { text: '', color: 'gray' },
    ...shown,
    ...(found.length ? [] : [{ text: '  nothing matches; Backspace to widen the search', color: 'darkgray' } as CommandRow]),
  ];
}

/** Cuts text at spaces to rows of at most this width. */
function fold(text: string, width: number): string[] {
  const rows: string[] = [];
  let rest = text;
  while (rest.length > width) {
    const space = rest.lastIndexOf(' ', width);
    const at = space > 0 ? space : width;
    rows.push(rest.slice(0, at));
    rest = rest.slice(at).trimStart();
  }
  return [...rows, rest];
}

/** One command's rows: a long description continues under itself, and on a narrow screen starts under the name. */
function entry(c: Command, used: number | undefined, width: number): CommandRow[] {
  const text = `${c.description}${used ? `  (used ${used}×)` : ''}`;
  const column = 34;
  const gray = (t: string): CommandRow => ({ text: t, color: 'gray' });
  if (width - column < 24 || c.command.length > column - 4) return [gray(`   ${c.command}`), ...fold(text, Math.max(10, width - 6)).map((t) => gray(`      ${t}`))];
  return fold(text, width - column - 1).map((t, i) => gray(`${i ? ''.padEnd(column) : `   ${c.command.padEnd(column - 3)}`}${t}`));
}

/** The commands under their headings. A group stands where its best ranked command would, and keeps that order inside. */
function grouped(found: readonly Command[], usage: Record<string, number>, width = 100): CommandRow[] {
  const groups = new Map<string, Command[]>();
  for (const c of found) { const name = c.group ?? 'Other'; groups.set(name, [...(groups.get(name) ?? []), c]); }
  const shown = new Set<string>();
  // Each command's worked example stands once, under its first line (issue 36).
  const example = (c: Command): CommandRow[] => {
    const verb = verbOf(c.command);
    const e = EXAMPLES[verb];
    if (!e || shown.has(verb)) return [];
    shown.add(verb);
    return [{ text: `      e.g. ${e}`, color: 'darkgray' }];
  };
  return [...groups].flatMap(([name, commands]): CommandRow[] => [
    { text: ` ${name} (${commands.length})`, color: 'cyan' },
    ...commands.flatMap((c) => [...entry(c, usage[verbOf(c.command)], width), ...example(c)]),
  ]);
}

/** How far the list can be scrolled in a space of this height. */
export function lastOffset(list: readonly Command[], scope: HelpScope, search: string, height: number, width = 100): number {
  return Math.max(0, grouped(ranked(list, {}, scope, search), {}, width).length - Math.max(1, height - 2));
}
