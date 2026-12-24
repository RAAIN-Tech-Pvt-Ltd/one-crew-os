/**
 * Replies to messages sent from onecrew (issue 81). A computer that sent someone a message tells the hub; when that
 * person writes back to the company's app or bot, the hub keeps their words for that computer until it fetches them. The
 * hub never holds the message itself, and words from someone nobody wrote to are not kept.
 */
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../state.ts';

export interface SentNote { workspace: string; message: string; to: string; by: string; at: number }
export interface Reply { id: string; workspace: string; message: string; for: string; from: string; via: string; words: string; at: number }
interface Kept { sent: SentNote[]; replies: Reply[]; seen: string[] }

/** How long after a message a person's words still count as an answer to it. */
export const ANSWERS_MS = 14 * 86_400_000;
const KEEP = 500;
const NAME = /^[A-Za-z0-9][\w.-]{0,62}$/;
const file = (home: string): string => join(home, 'hub', 'messages.json');
const read = (home: string): Kept => ({ sent: [], replies: [], seen: [], ...readJson<Partial<Kept>>(file(home), {}) });
const write = (home: string, k: Kept): void => writeJsonAtomic(file(home), { version: 1, sent: k.sent.slice(-KEEP), replies: k.replies.slice(-KEEP), seen: k.seen.slice(-KEEP) }, 0o600);

export function noteSent(home: string, by: string, raw: Record<string, unknown>, now: number): void {
  if (typeof raw.workspace !== 'string' || !NAME.test(raw.workspace)) throw new Error('workspace is not a plain name');
  if (typeof raw.message !== 'string' || !/^M-\d{1,9}$/.test(raw.message)) throw new Error('message is a message id');
  if (typeof raw.to !== 'string' || !NAME.test(raw.to)) throw new Error('to is an employee id');
  const k = read(home);
  k.sent = [...k.sent.filter((s) => now - s.at < ANSWERS_MS), { workspace: raw.workspace, message: raw.message, to: raw.to, by, at: now }];
  write(home, k);
}

/** Keeps a person's words for whoever wrote to them last. False when nobody did; the same delivery twice counts once. */
export function takeWords(home: string, from: string, via: string, words: string, id: string, now: number): boolean {
  const k = read(home);
  const last = k.sent.filter((s) => s.to === from && now - s.at < ANSWERS_MS).at(-1);
  if (!last || !words.trim()) return false;
  const key = `${via}:${id}`;
  if (k.seen.includes(key)) return true;
  k.seen.push(key);
  k.replies.push({ id: key, workspace: last.workspace, message: last.message, for: last.by, from, via, words: words.trim().slice(0, 4000), at: now });
  write(home, k);
  return true;
}
export const repliesFor = (home: string, who: string, workspace: string): Reply[] => read(home).replies.filter((r) => r.for === who && r.workspace === workspace);
/** The computer has them, so the hub forgets them. */
export function dropReplies(home: string, who: string, ids: unknown): number {
  const k = read(home), gone = new Set(Array.isArray(ids) ? ids.map(String) : []);
  const left = k.replies.filter((r) => !(r.for === who && gone.has(r.id)));
  const n = k.replies.length - left.length;
  write(home, { ...k, replies: left });
  return n;
}
