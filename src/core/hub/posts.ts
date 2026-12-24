/**
 * Answers to company posts given in a chat channel (issue 386). A computer that has a post waiting tells the hub which
 * people may answer it and gets a key, which the buttons carry; the channel calls the hub with the press; the hub keeps
 * the answer of a person it can name from the employee registry; the computer fetches it and applies it with every check
 * the terminal makes. The hub holds the topic and the approvers, never the post's words, and publishes nothing.
 */
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../state.ts';
import { line } from './inbox.ts';

export const POST_ACTIONS = ['approve', 'change', 'reject'] as const;
export type PostAction = (typeof POST_ACTIONS)[number];
export interface PostAnswer { by: string; action: PostAction; words?: string; via: string; at: number; state: 'pending' | 'applied' | 'refused'; detail?: string }
export interface PostAsk { key: string; workspace: string; post: string; hash: string; topic: string; approvers: string[]; askedBy: string; at: number; closed?: boolean; answers: PostAnswer[] }

const KEEP = 300;
/** WhatsApp lets a business write freely to a person for a day after their last message; an hour is kept in hand. */
const OPEN_MS = 23 * 3_600_000;
interface Talk { seen: number; awaits?: { key: string; action: PostAction } }
const NAME = /^[A-Za-z0-9][\w.-]{0,62}$/;
export const KEY = /^[A-Za-z0-9_-]{22}$/;
const file = (home: string): string => join(home, 'hub', 'posts.json');
const talks = (home: string): Record<string, Talk> => readJson<{ talks?: Record<string, Talk> }>(join(home, 'hub', 'talks.json'), {}).talks ?? {};
const read = (home: string): PostAsk[] => readJson<{ asks?: PostAsk[] }>(file(home), {}).asks ?? [];
const write = (home: string, asks: PostAsk[]): void => writeJsonAtomic(file(home), { version: 1, asks: asks.slice(-KEEP) }, 0o600);

/** Opens a post for answers and gives its key. A newer version of the same post closes the ones before it. */
export function openAsk(home: string, askedBy: string, raw: Record<string, unknown>, now: number): string {
  const approvers = Array.isArray(raw.approvers) ? raw.approvers.filter((a): a is string => typeof a === 'string' && NAME.test(a)).slice(0, 100) : [];
  if (typeof raw.workspace !== 'string' || !NAME.test(raw.workspace)) throw new Error('workspace is not a plain name');
  if (typeof raw.post !== 'string' || !/^P-\d{1,9}$/.test(raw.post)) throw new Error('post is a post id');
  if (typeof raw.hash !== 'string' || !/^[0-9a-f]{64}$/.test(raw.hash)) throw new Error('hash is a SHA-256');
  if (!approvers.length) throw new Error('nobody was named who may answer it');
  const asks = read(home);
  const same = (a: PostAsk): boolean => a.askedBy === askedBy && a.workspace === raw.workspace && a.post === raw.post;
  const open = asks.find((a) => same(a) && !a.closed && a.hash === raw.hash);
  if (open) return open.key;
  for (const a of asks) if (same(a)) a.closed = true;
  const key = randomBytes(16).toString('base64url');
  asks.push({ key, workspace: raw.workspace, post: raw.post, hash: raw.hash, topic: line(raw.topic, 140), approvers, askedBy, at: now, answers: [] });
  write(home, asks);
  return key;
}

/**
 * One press by a person the caller already named. The first answer of each person counts; pressing again changes nothing
 * and says so. Throws when the post is closed or the person may not answer it.
 */
export function answerAsk(home: string, i: { key: string; by: string; action: string; words?: string; via: string }, now: number): { said: string; repeat: boolean } {
  const action = POST_ACTIONS.find((a) => a === i.action);
  const asks = read(home);
  const ask = KEY.test(i.key) ? asks.find((a) => a.key === i.key) : undefined;
  if (!action || !ask) throw new Error('that is not a post waiting for an answer');
  if (!ask.approvers.includes(i.by)) throw new Error('refused: you are not one of the people who may approve this post');
  const before = ask.answers.find((a) => a.by === i.by);
  if (before) return { said: `You already answered: ${SAID[before.action]}.`, repeat: true };
  if (ask.closed) throw new Error('this post has a newer version or was already settled; look at the newest message');
  const words = line(i.words ?? '', 500);
  if (action !== 'approve' && !words) throw new Error(action === 'change' ? 'say what to change' : 'say why');
  ask.answers.push({ by: i.by, action, ...(words ? { words } : {}), via: i.via, at: now, state: 'pending' });
  write(home, asks);
  return { said: `Taken: ${SAID[action]}. It counts once ${ask.workspace} has checked it.`, repeat: false };
}
const SAID: Record<PostAction, string> = { approve: 'approved', change: 'sent back with your change', reject: 'rejected' };
export const topicOf = (home: string, key: string): string | undefined => read(home).find((a) => a.key === key)?.topic;

/** The answers that still wait for one workspace of the person who asked. */
export function answersFor(home: string, askedBy: string, workspace: string): { key: string; post: string; hash: string; answer: PostAnswer }[] {
  return read(home).filter((a) => a.askedBy === askedBy && a.workspace === workspace).flatMap((a) => a.answers.filter((x) => x.state === 'pending').map((answer) => ({ key: a.key, post: a.post, hash: a.hash, answer })));
}

/** What the computer did with one answer; `close` ends the asking, because the post is settled. */
export function settleAnswer(home: string, askedBy: string, raw: Record<string, unknown>): PostAnswer {
  const asks = read(home);
  const ask = asks.find((a) => a.key === raw.key && a.askedBy === askedBy);
  const answer = ask?.answers.find((a) => a.by === raw.by && a.state === 'pending');
  if (!ask || !answer) throw new Error('no such answer is waiting');
  if (raw.outcome !== 'applied' && raw.outcome !== 'refused') throw new Error('the outcome is applied or refused');
  Object.assign(answer, { state: raw.outcome, ...(raw.detail ? { detail: line(raw.detail, 200) } : {}) });
  if (raw.close === true) ask.closed = true;
  write(home, asks);
  return answer;
}

/** Keeps that a person wrote to the company on WhatsApp, and which answer their next words belong to, if any. */
export function heard(home: string, person: string, now: number, awaits?: { key: string; action: PostAction }): void {
  const all = talks(home);
  all[person] = { seen: now, ...(awaits ? { awaits } : {}) };
  writeJsonAtomic(join(home, 'hub', 'talks.json'), { version: 1, talks: all }, 0o600);
}
export const awaited = (home: string, person: string, now: number): Talk['awaits'] => { const t = talks(home)[person]; return t && now - t.seen < OPEN_MS ? t.awaits : undefined; };
/** Which of these people the company may write to on WhatsApp without a template now. */
export const reachable = (home: string, people: readonly string[], now: number): string[] => { const t = talks(home); return people.filter((p) => t[p] && now - t[p].seen < OPEN_MS); };
