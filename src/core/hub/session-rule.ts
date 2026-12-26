/**
 * How long a sign-in to the company's server lasts, and how recent it must be for the server's terminal. The company's
 * owners choose; it is kept with the rest of the hub's settings and read at every request, so a shorter choice counts
 * for whoever is signed in already.
 */
import { companyRecord } from '../company/home.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';

const HOUR = 3_600_000, DAY = 24 * HOUR;
export const STAY = {
  day: { label: 'A day without use, a week at most', idle: DAY, max: 7 * DAY },
  week: { label: 'A week without use, 30 days at most', idle: 7 * DAY, max: 30 * DAY },
  month: { label: '30 days, used or not', idle: 30 * DAY, max: 30 * DAY },
} as const;
export const CONFIRM = {
  hour: { label: 'Signed in within the last hour', fresh: HOUR },
  day: { label: 'Signed in within the last 12 hours', fresh: 12 * HOUR },
  never: { label: 'Being signed in is enough', fresh: Infinity },
} as const;
export type Stay = keyof typeof STAY;
export type ConfirmEvery = keyof typeof CONFIRM;
/** No choice allows longer than this. */
export const LONGEST_MS = 30 * DAY;

interface Kept { stay?: string; terminal?: string }
const file = (root: string): string => companyRecord(root, 'hub.json');

/** The choice in force. A value nobody could have chosen falls to the strictest one, never to a longer one. */
export function sessionRule(root: string): { stay: Stay; terminal: ConfirmEvery; idle: number; max: number; fresh: number } {
  const k = readRecord<Kept>(file(root), {});
  const stay: Stay = k.stay === undefined ? 'week' : Object.hasOwn(STAY, k.stay) ? k.stay as Stay : 'day';
  const terminal: ConfirmEvery = k.terminal === undefined ? 'day' : Object.hasOwn(CONFIRM, k.terminal) ? k.terminal as ConfirmEvery : 'hour';
  return { stay, terminal, idle: STAY[stay].idle, max: STAY[stay].max, fresh: CONFIRM[terminal].fresh };
}

export function setSessionRule(root: string, change: { stay?: string; terminal?: string }): void {
  if (change.stay !== undefined && !Object.hasOwn(STAY, change.stay)) throw new Error(`staying signed in is ${Object.keys(STAY).join(', ')}`);
  if (change.terminal !== undefined && !Object.hasOwn(CONFIRM, change.terminal)) throw new Error(`the terminal asks ${Object.keys(CONFIRM).join(', ')}`);
  writeJsonAtomic(file(root), { version: 1, ...readRecord<object>(file(root), {}), ...change });
}
