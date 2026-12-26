/**
 * What one person set for themselves: how the chat and their agents should work with them, their own words for each
 * assistant, and where results reach them. It is kept on this computer or the company server, closed to other people,
 * and never in the company repository. Personal words change how something is said, never what may be read.
 */
import { join } from 'node:path';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { CHANNELS, type Channel } from './people.ts';

/** Where a result goes. The Inbox unless turned off; the rest only when chosen. */
export interface Places { inbox?: boolean; /** owner/name: each result opens an issue there. */ repo?: string; /** A folder of the company Drive, by its layout key. */ folder?: string; apps?: Channel[]; /** Also a run that found nothing. */ always?: boolean }
export interface Preferences { chat?: string; agents?: string; roles?: Record<string, string>; /** `job:<name>` or `role:<name>`. */ results?: Record<string, Places>; /** When the last result of each was handed over. */ seen?: Record<string, number> }

export const LONGEST_WORDS = 2_000;
const HERE = '_this-computer';
const file = (home: string, who: string | undefined): string => {
  if (who !== undefined && !/^[\w.@-]{1,64}$/.test(who)) throw new Error('not an employee id');
  return join(home, 'people-preferences', `${who ?? HERE}.json`);
};
export const preferences = (home: string, who: string | undefined): Preferences => readRecord<Preferences>(file(home, who), {});
export function savePreferences(home: string, who: string | undefined, change: (p: Preferences) => Preferences): Preferences {
  const next = change(preferences(home, who));
  writeJsonAtomic(file(home, who), next, 0o600);
  return next;
}

export function words(v: unknown, what: string): string {
  const t = typeof v === 'string' ? v.trim() : '';
  if (t.length > LONGEST_WORDS) throw new Error(`${what} is at most ${LONGEST_WORDS} characters`);
  return t;
}
export function setWords(home: string, who: string | undefined, o: { chat?: unknown; agents?: unknown; role?: { name: string; words: unknown } }): Preferences {
  return savePreferences(home, who, (p) => {
    const next = { ...p };
    if (o.chat !== undefined) next.chat = words(o.chat, 'what the chat should know');
    if (o.agents !== undefined) next.agents = words(o.agents, 'what your agents should know');
    if (o.role) next.roles = { ...p.roles, [o.role.name]: words(o.role.words, 'your own instructions') };
    return next;
  });
}

/** Checks what a form or a command sent; whether the person may write there is the caller's to check. */
export function placesOf(b: Record<string, unknown>): Places {
  const t = (k: string): string => (typeof b[k] === 'string' ? (b[k] as string).trim() : '');
  const apps = (Array.isArray(b.apps) ? b.apps.map(String) : []) as Channel[];
  for (const a of apps) if (!CHANNELS.includes(a)) throw new Error(`'${a}' is not a chat app`);
  if (t('repo') && !/^[\w.-]+\/[\w.-]+$/.test(t('repo'))) throw new Error('a repository is owner/name');
  if (t('folder') && !/^[\w./{} &()-]{1,120}$/.test(t('folder'))) throw new Error('that is not a Drive folder');
  const p: Places = { inbox: b.inbox !== false, ...(t('repo') ? { repo: t('repo') } : {}), ...(t('folder') ? { folder: t('folder') } : {}), ...(apps.length ? { apps } : {}), ...(b.always === true ? { always: true } : {}) };
  if (!p.inbox && !p.repo && !p.folder && !p.apps) throw new Error('choose at least one place for the result');
  return p;
}
export const setPlaces = (home: string, who: string | undefined, of: string, p: Places): Preferences => savePreferences(home, who, (had) => ({ ...had, results: { ...had.results, [of]: p } }));
/** An assistant's findings are in the company's Inbox already, so only a job goes to the person's own when nothing is set. */
export const placesFor = (p: Preferences, of: string): Places | undefined => p.results?.[of] ?? (of.startsWith('job:') ? { inbox: true, always: true } : undefined);
