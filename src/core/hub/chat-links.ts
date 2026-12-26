/**
 * How a person says who they are in a chat app: signed in here, they get a code that is good once and for fifteen
 * minutes, and send it to the company's bot from their own account there. The service names the sender, so nobody types
 * or looks up an id, and nobody can claim someone else's account.
 */
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { setContact, type Channel } from '../company/people.ts';
import { readJson, writeJsonAtomic } from '../state.ts';

const LIVE_MS = 15 * 60_000;
const CODE = /\bjoin-[0-9a-f]{20}\b/;
interface Kept { hash: string; who: string; via: Channel; at: number }
const file = (home: string): string => join(home, 'hub', 'chat-links.json');
const hashOf = (code: string): string => createHash('sha256').update(code).digest('hex');
const live = (home: string, now: number): Kept[] => readJson<Kept[]>(file(home), []).filter((k) => now - k.at < LIVE_MS);
const save = (home: string, all: Kept[]): void => writeJsonAtomic(file(home), all, 0o600);

export function newLink(home: string, who: string, via: Channel, now: number): string {
  const code = `join-${randomBytes(10).toString('hex')}`;
  save(home, [...live(home, now).filter((k) => k.who !== who || k.via !== via), { hash: hashOf(code), who, via, at: now }]);
  return code;
}

/** What to answer to words that hold a code, and who it linked; undefined when they hold none. A code is used up whatever comes of it. */
export function takeLink(root: string, home: string, via: Channel, user: string, words: string, now: number): { said: string; who?: string } | undefined {
  const code = CODE.exec(words.toLowerCase())?.[0];
  if (!code) return undefined;
  const all = live(home, now), hit = all.find((k) => k.hash === hashOf(code) && k.via === via);
  if (!hit) return { said: 'That code is used or too old. Press Link me in OneCrew OS for a new one.' };
  save(home, all.filter((k) => k !== hit));
  try { setContact(root, hit.who, { [via]: user }); } catch (e) { return { said: `Not linked: ${(e as Error).message}.` }; }
  return { said: `You are linked as ${hit.who}. Messages from OneCrew OS reach you here.`, who: hit.who };
}
