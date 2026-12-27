/**
 * Clocking in and out while the company server cannot be reached. What the person did is kept on this computer with the
 * time they did it, in order, and sent when the server answers again. It belongs to the person who was signed in: it is
 * never sent as somebody else. A refusal by the server is kept as well, so that nobody finds missing hours later.
 */
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { withLock } from '../lock.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import type { Day } from './day-view.ts';

export interface Waiting { id: string; verb: 'clockin' | 'clockout'; args: string[]; at: string; tz: string }
export interface Kept { /** The day as the server last said it. */ day?: Day; waiting: Waiting[]; refused: string[] }
type File = Record<string, Kept>;

const file = (home: string): string => join(home, 'host', 'day.json');
const change = <T>(home: string, address: string, fn: (k: Kept) => T): T => withLock(`${file(home)}.lock`, () => {
  const all = readRecord<File>(file(home), {}), k: Kept = { ...all[address], waiting: all[address]?.waiting ?? [], refused: all[address]?.refused ?? [] };
  const r = fn(k);
  writeJsonAtomic(file(home), { ...all, [address]: k }, 0o600);
  return r;
});

export const kept = (home: string, address: string): Kept => { const k = readRecord<File>(file(home), {})[address]; return { waiting: [], refused: [], ...k }; };
export const newWaiting = (verb: Waiting['verb'], args: string[], at: Date, tz: string): Waiting => ({ id: `day-${randomBytes(10).toString('hex')}`, verb, args, at: at.toISOString(), tz });
export const keepDay = (home: string, address: string, day: Day): void => change(home, address, (k) => { k.day = day; });
export const wait = (home: string, address: string, w: Waiting): void => change(home, address, (k) => { k.waiting.push(w); });
export const settled = (home: string, address: string, id: string, refused?: string): void => change(home, address, (k) => { k.waiting = k.waiting.filter((w) => w.id !== id); if (refused) k.refused = [...k.refused, refused].slice(-5); });
export const heard = (home: string, address: string): string[] => change(home, address, (k) => { const r = k.refused; k.refused = []; return r; });

/** The last known day with what still waits put on top, so that the button and Home say what the person did. */
export function dayWith(k: Kept): Day | undefined {
  if (!k.day) return undefined;
  const d: Day = { ...k.day };
  for (const w of k.waiting) {
    if (w.verb === 'clockin') d.since ??= w.at;
    else if (d.since) { d.minutes += Math.max(0, Math.round((Date.parse(w.at) - Date.parse(d.since)) / 60_000)); delete d.since; }
  }
  if (k.waiting.length) d.unsent = k.waiting.length;
  return d;
}
