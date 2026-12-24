/**
 * What to type next when a run goes wrong, read from what it said, so nobody has to remember the commands. A suggestion
 * is only text: nothing runs until the person types it.
 */
import type { EntryView } from '../core/protocol.ts';
import { portsIn } from '../core/ports.ts';

export interface Hint { command: string; why: string }

type Run = Pick<EntryView, 'state' | 'exitCode' | 'tail' | 'note'>;

export const failed = (e: Run | undefined): boolean => e?.state === 'lost' || (e?.state === 'exited' && e.exitCode !== 0);

/** `name` is left out on the project's own tab, where commands need none. */
export function hintsFor(e: Run | undefined, name = ''): Hint[] {
  if (!e || !failed(e)) return [];
  const to = (verb: string) => (name ? `${verb} ${name}` : verb);
  const said = e.tail.join('\n');
  const port = portsIn(e.tail).taken ?? Number(/port (\d+) is already in use/.exec(e.note ?? '')?.[1] ?? 0);
  if (port) return [{ command: to('free'), why: `see what holds port ${port} and stop it` }, { command: to('start'), why: 'then start again' }];
  if (/Cannot find (module|package)|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|node_modules missing/i.test(said) && !/the file .* does not exist/.test(e.note ?? '')) {
    return [{ command: name ? `use ${name}, then !npm install` : '!npm install', why: 'a package it needs is not installed' }, { command: to('start'), why: 'then start again' }];
  }
  if (/the setting \S+ is missing/.test(e.note ?? '')) return [{ command: to('start'), why: 'after adding the setting to its .env' }];
  if (/, and this is another version/.test(e.note ?? '')) return [{ command: to('start'), why: 'after changing to the version it needs' }];
  if (/command not found|: not found$|is not recognized as|was not found/im.test(`${said}\n${e.note ?? ''}`)) return [{ command: to('logs'), why: 'a program it calls was not found: the log names it' }, { command: to('start'), why: 'after installing it' }];
  if (e.state === 'lost') return [{ command: to('start'), why: 'its process was lost' }];
  return [{ command: to('logs'), why: 'read what it said' }, { command: to('rebuild'), why: 'start again from a clean build' }];
}

/** The commands alone, in order: the reason is already on screen beside them. */
export const fixLine = (hints: Hint[]): string => hints.map((h) => h.command).join(', then ');
