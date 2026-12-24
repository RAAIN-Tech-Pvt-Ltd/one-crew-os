/**
 * What every connector to a tool the company uses keeps (issue 178), taken from the first two, Google Drive and Slack.
 * A connector knows one tool's calls and how that tool says who may see what. The functions here own what must hold for
 * every tool: a person reaches only what the tool itself lets them reach, asked at that moment; nothing closed is named
 * to them; and each read and write is in an audit trail. A connector is never called except through them.
 */
import { join } from 'node:path';
import type { Employee } from '../company/people.ts';
import { appendAudit } from '../hub/audit.ts';
import { workspacePaths } from '../paths.ts';

export type Person = Pick<Employee, 'id' | 'email' | 'department' | 'authority' | 'status' | 'contact'>;
/** Something in the tool: a place that holds things (a folder, a channel), or one of the things. */
export interface Resource {
  id: string;
  name: string;
  /** The place it is in; absent for a place. */
  place?: string;
  /** When it last changed, in ISO form. */
  changed?: string;
  url?: string;
}
export interface Verdict { ok: boolean; why: string }

export interface Connector {
  readonly id: string;
  readonly label: string;
  /** Which account it uses, or what is missing before it can be used. */
  status(): { ready: boolean; says: string };
  /** The places this person may open, asked now. */
  places(p: Person): Promise<Resource[]>;
  /** Whether each thing in a place has sharing of its own, and so is checked by itself. */
  readonly eachItsOwn: boolean;
  /** What is in a place, newest first; with `since`, only what changed after it. */
  items(place: string, since?: number): Promise<Resource[]>;
  /** The text of one thing. */
  content(id: string): Promise<string>;
  /** Asks the tool now, never a cache, whether the person may open a place or a thing, or change it. */
  mayOpen(p: Person, id: string, write?: boolean): Promise<Verdict>;
  /** Adds something to a place. A tool that is only read has none. */
  add?(place: string, o: { name?: string; text: string; by: string }): Promise<Resource>;
}

/** Names that must not appear on a connector: none may remove or reorganise what the company keeps. */
export const FORBIDDEN = ['delete', 'remove', 'trash', 'move', 'archive', 'update'];
/** The same words for a thing that is not there and for one that is closed, so an answer never says that it exists. */
export const CLOSED = 'there is no such thing here, or you may not open it';

export interface Use { root: string; home?: string; connector: Connector; as: Person; now?: number }
export const auditOf = (root: string, home?: string): string => join(workspacePaths(root, home).dir, 'connectors', 'audit.jsonl');

const note = (u: Use, what: string, scope: string, outcome: 'ok' | 'refused' | 'failed', detail = ''): void => {
  appendAudit(auditOf(u.root, u.home), { who: u.as.id, what, scope: `${u.connector.id}:${scope}`, outcome, from: 'this computer', ...(detail ? { detail } : {}) }, u.now ?? Date.now());
};

/** One act on one thing: refused unless the person may, and kept in the trail either way. */
async function act<T>(u: Use, what: string, id: string, write: boolean, run: () => Promise<T>): Promise<T> {
  const s = u.connector.status();
  if (!s.ready) throw new Error(`${u.connector.label} is not connected: ${s.says}`);
  if (u.as.status !== 'active') { note(u, what, id, 'refused', 'not an active employee'); throw new Error(CLOSED); }
  const v = await u.connector.mayOpen(u.as, id, write);
  if (!v.ok) {
    note(u, what, id, 'refused', v.why);
    // Someone who may read a thing learns why they may not change it; anyone else learns nothing about it.
    throw new Error(write && (await u.connector.mayOpen(u.as, id)).ok ? `refused: ${v.why}` : CLOSED);
  }
  try {
    const r = await run();
    note(u, what, id, 'ok');
    return r;
  } catch (e) { note(u, what, id, 'failed', (e as Error).message); throw e; }
}

const open = async (u: Use, all: Resource[]): Promise<Resource[]> => {
  if (!u.connector.eachItsOwn) return all;
  const out: Resource[] = [];
  for (const r of all) if ((await u.connector.mayOpen(u.as, r.id)).ok) out.push(r);
  return out;
};

/** The places this person may open. One that is closed to them is left out without a word. */
export async function places(u: Use): Promise<Resource[]> {
  const s = u.connector.status();
  if (!s.ready) throw new Error(`${u.connector.label} is not connected: ${s.says}`);
  if (u.as.status !== 'active') return [];
  const mine = await u.connector.places(u.as);
  note(u, 'places listed', '*', 'ok', `${mine.length}`);
  return mine;
}
/** What the person may open in a place. */
export const items = (u: Use, place: string, since?: number): Promise<Resource[]> => act(u, since === undefined ? 'listed' : 'changes read', place, false, async () => open(u, await u.connector.items(place, since)));
export const read = (u: Use, id: string): Promise<string> => act(u, 'read', id, false, () => u.connector.content(id));
/** What changed since a time in every place the person may open, newest first. */
export async function changes(u: Use, since: number): Promise<Resource[]> {
  const out: Resource[] = [];
  for (const p of await places(u)) out.push(...await items(u, p.id, since));
  return out.sort((a, b) => (b.changed ?? '').localeCompare(a.changed ?? ''));
}
export function add(u: Use, place: string, o: { name?: string; text: string }): Promise<Resource> {
  if (!u.connector.add) throw new Error(`${u.connector.label} is only read here`);
  if (!o.text.trim()) throw new Error('say what to write');
  return act(u, 'written', place, true, () => u.connector.add!(place, { ...o, by: u.as.id }));
}
