/**
 * Default help: the few commands a developer uses every day, grouped by what they are for, on one screen. Every other
 * command is listed by area under `help advanced`. What onecrew does for a company is added once this workspace has one.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { hasRegistry } from '../core/company/people.ts';
import { readSettings } from '../core/roles/pack.ts';

type Row = readonly [command: string, what: string];

/** As typed at the prompt; the shell puts `onecrew ` in front of each. */
export const EVERYDAY: readonly (readonly [group: string, rows: readonly Row[]])[] = [
  ['Start', [
    ['look', 'what this repository runs and what stands out; no setup, writes nothing'],
    ['setup', 'set this repository up; nothing is written until you confirm'],
  ]],
  ['Run projects', [
    ['deck', 'every project live on one screen'],
    ['start <project>', 'run one; stop, restart and logs take the same name'],
  ]],
  ['Hand work over', [
    ['next', 'what to do next, and why'],
    ['pause', 'save where this session stopped; resume brings it back'],
  ]],
  ['Check work', [
    ['tests --changed', 'run the tests a change needs'],
    ['standards check', 'every check here; one that did not run is never "passed"'],
  ]],
  ['Use agents', [
    ['agent start <name>', 'open Claude Code, Codex, OpenCode or another here, with your own account'],
    ['history [text]', 'find any past chat, whichever account it was with'],
  ]],
];

export const COMPANY_ROWS: readonly Row[] = [
  ['company setup', 'people, GitHub organization, knowledge repositories and Drive'],
  ['role', 'roles that watch your company: role on <name>, role run <name>'],
  ['inbox', 'what they found: inbox approve, reject, done or ignore <id>'],
];

const MORE: readonly Row[] = [
  ['help <command>', 'what one command takes; it runs nothing'],
  ['help advanced', 'every other command, by area'],
  ['help keys', 'every place and key'],
];

/** Whether this workspace keeps a company: people in its registry, or a role of its own or switched on. */
export function keepsCompany(root: string | null | undefined): boolean {
  if (!root) return false;
  try {
    return hasRegistry(root) || readSettings(root).enabled.length > 0 || existsSync(join(root, '.onecrew', 'roles'));
  } catch { return true; /* there is something, and it cannot be read: help must not hide the commands that say so */ }
}

/** `shell` writes each command as typed in a terminal; without it, as typed at onecrew's own prompt. */
export function everydayHelp(o: { shell: boolean; company: boolean }): string {
  const groups: (readonly [string, readonly Row[]])[] = [
    ...EVERYDAY.map(([g, rows], i) => [g, i === 0 && o.shell ? [['', 'open the workspace'] as Row, ...rows] : rows] as const),
    ...(o.company ? [['Company', COMPANY_ROWS] as const] : []),
    ['More', MORE],
  ];
  const typed = (c: string): string => (o.shell ? `onecrew ${c}`.trimEnd() : c);
  const label = Math.max(...groups.map(([g]) => g.length)) + 2;
  const width = Math.max(...groups.flatMap(([, rows]) => rows.map(([c]) => typed(c).length))) + 2;
  return groups.map(([g, rows]) => rows.map(([c, what], i) => `${(i ? '' : g).padEnd(label)}${typed(c).padEnd(width)}${what}`).join('\n')).join('\n\n');
}
