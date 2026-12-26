/**
 * Every conversation with a coding agent in one list: the sessions held here and the ones held in the programs
 * themselves, across accounts and providers, newest first.
 */
import { basename, resolve } from 'node:path';
import type { PaneProvider } from './adapters.ts';
import type { Outside } from './external.ts';
import type { PaneStore } from './sessions.ts';

export interface Chat {
  account: string;
  provider: PaneProvider;
  title: string;
  /** The first thing asked in it, which is searched beside the title. */
  first: string;
  project: string;
  at: number;
  /** A session held here, by its id. */
  session?: string;
  /** A conversation held in the program itself, by the program's id. */
  outside?: string;
}

/** What was asked first in each session; it never changes, so each log is read once for it. */
const firsts = new Map<string, string>();
function firstAsked(store: PaneStore, id: string): string {
  const key = `${store.dir}/${id}`;
  const had = firsts.get(key);
  if (had !== undefined) return had;
  const line = store.transcript(id, Number.MAX_SAFE_INTEGER).find((l) => l.startsWith('you> '))?.slice(5);
  if (line !== undefined) firsts.set(key, line);
  return line ?? '';
}

/** Of the conversations found in a program: not the ones started here, nor deleted ones; one opened here stays. */
export function heldOutside(store: PaneStore, found: readonly Outside[]): Outside[] {
  const sessions = store.list();
  const opened = new Set(sessions.flatMap((s) => (s.adopted ? [s.adopted] : [])));
  const ours = new Set(sessions.flatMap((s) => (s.adopted ? (s.ids ?? []).filter((id) => id !== s.adopted) : [...(s.ids ?? []), ...(s.resume ? [s.resume] : [])])));
  const gone = new Set(store.deleted());
  return found.filter((o) => !gone.has(o.id) && (opened.has(o.id) || !ours.has(o.id)));
}

export function listChats(store: PaneStore, outside: ReadonlyMap<string, { provider: PaneProvider; list: readonly Outside[] }>): Chat[] {
  const project = (dir?: string) => basename(resolve(dir ?? store.root));
  const sessions = store.list();
  const here = sessions.filter((s) => store.used(s))
    .map((s): Chat => ({ account: s.account, provider: s.provider, title: s.title, first: firstAsked(store, s.id), project: project(s.dir), at: s.at, session: s.id }));
  // One opened here is listed once, as the session it became.
  const opened = new Set(sessions.flatMap((s) => (s.adopted ? [s.adopted] : [])));
  const away = [...outside].flatMap(([account, { provider, list }]) => list.filter((o) => !opened.has(o.id))
    .map((o): Chat => ({ account, provider, title: o.title, first: '', project: project(o.dir), at: o.at, outside: o.id })));
  return [...here, ...away].sort((a, b) => b.at - a.at);
}

/** The chats whose title or first request holds every word typed. */
export function findChats(chats: readonly Chat[], text: string): Chat[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return chats.filter((c) => { const said = `${c.title} ${c.first}`.toLowerCase(); return words.every((w) => said.includes(w)); });
}

/** How long ago, in one word or two. */
export function ago(at: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h ago`;
  if (minutes < 60 * 24 * 14) return `${Math.floor(minutes / (60 * 24))}d ago`;
  return new Date(at).toISOString().slice(0, 10);
}
