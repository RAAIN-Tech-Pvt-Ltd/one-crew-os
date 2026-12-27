/**
 * A person's own working day: whether they are clocked in, their hours this week and their leave, and the commands that
 * change them, without typing who they are. A computer signed in to a company server uses that server, where everyone's
 * hours are kept and the sign-in says who it is. Otherwise the GitHub sign-in here says who it is, and the hours are
 * kept where this workspace's storage plan says. `--as <id>` names somebody by hand and always means this workspace.
 */
import { CompanyView } from '../host/company-view.ts';
import { ghAsync, type Gh } from '../host/github-work.ts';
import type { GitHubApi } from '../roles/github.ts';
import { dataHome } from '../paths.ts';
import { hrCommand } from './leave-cli.ts';
import { meCommand } from './me-cli.ts';
import { meView } from './me.ts';
import { hasRegistry, resolve, type Resolved } from './people.ts';
import { timeCommand } from './time-cli.ts';
import type { DayAnswer } from './day-view.ts';
import { dayWith, heard, keepDay, kept, newWaiting, settled, wait, type Waiting } from './day-queue.ts';

export const DAY_VERBS = ['clockin', 'clockout', 'timesheet', 'hr', 'me'] as const;
export type DayVerb = (typeof DAY_VERBS)[number];
export * from './day-view.ts';
export interface Ran { lines: string[]; code: number }

export interface DayIo { home?: string; env?: NodeJS.ProcessEnv; now?: Date; tz?: string; api?: GitHubApi; gh?: Gh; view?: CompanyView; /** This is the company server itself. */ onServer?: boolean; clock?: string }

const zone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
const NONE = 'No company is set up here. Connect to your company\'s server with onecrew host connect https://<address>, or set a company up with onecrew company setup.';
const older = (view: CompanyView): string => `${new URL(view.address()!).host} runs a version that cannot keep hours yet, so nothing was recorded. Ask whoever runs it to update it.`;

/** The company server to use, when this computer is signed in to one. */
function away(io: DayIo): CompanyView | undefined {
  if (io.onServer ?? process.env.ONECREW_SERVER !== undefined) return undefined;
  const view = io.view ?? new CompanyView(io.home ?? dataHome());
  return view.address() ? view : undefined;
}

/** Runs one of the commands in this workspace, as the person `api` says is signed in unless --as names one. */
export function runHere(verb: DayVerb, args: string[], root: string, io: DayIo = {}): Ran {
  const named = args.includes('--as') || args.includes('--help') || args.includes('-h');
  const a = named ? args : [...args, '--as', 'me'];
  return verb === 'hr' ? hrCommand(a, root, io) : verb === 'me' ? meCommand(a, root, io) : timeCommand(verb, a, root, io);
}

/** The server did not answer, or the sign-in there ended: what is done now is kept and sent later. */
const unreachable = (status: number): boolean => status === 502 || status === 503 || status === 504 || status === 401;

type Answered = { status: number; lines: string[]; code: number };
async function there(view: CompanyView, body: object, key?: string): Promise<Answered> {
  const a = await view.ask('POST', 'do/my-time', body, key);
  if (a.status === 404) return { status: 404, lines: [older(view)], code: 1 };
  try {
    const r = JSON.parse(a.text) as { result?: Ran; error?: string } & Partial<Ran>, ran = r.result ?? r;
    if (a.status === 200 && Array.isArray(ran.lines)) return { status: 200, lines: ran.lines, code: ran.code ?? 0 };
    return { status: a.status, lines: [r.error ?? a.text], code: 1 };
  } catch { return { status: a.status, lines: [a.text || `the server answered ${a.status}`], code: 1 }; }
}

const bodyOf = (w: Waiting): object => ({ verb: w.verb, args: w.args, tz: w.tz, at: w.at });

/** The day as the server has it, with what still waits here on top; the last one known when it does not answer. */
async function myDayThere(view: CompanyView, home: string, address: string, tz: string): Promise<DayAnswer> {
  const a = await view.ask('GET', `read/my-day?tz=${encodeURIComponent(tz)}`), last = (): DayAnswer | undefined => { const day = dayWith(kept(home, address)); return day && { day }; };
  if (a.status === 404) return { problem: older(view) };
  if (a.status !== 200) return (unreachable(a.status) ? last() : undefined) ?? { problem: a.text };
  let r: DayAnswer;
  try { r = JSON.parse(a.text) as DayAnswer; } catch { return { problem: `${new URL(address).host} gave an answer that cannot be read` }; }
  const k = kept(home, address);
  if ('day' in r && r.day && (!k.waiting.length || k.day?.who === r.day.who)) { keepDay(home, address, r.day); return last()!; }
  return r;
}

/** Sends what waited, in order, to the server it was meant for and only as the person who did it. Says how many are left. */
export async function sendWaiting(view: CompanyView, home: string): Promise<number> {
  const address = view.address();
  if (!address) return 0;
  const k = kept(home, address);
  if (!k.waiting.length) return 0;
  const a = await view.ask('GET', `read/my-day?tz=${encodeURIComponent(k.waiting[0]!.tz)}`);
  let who: string | undefined;
  try { who = (JSON.parse(a.text) as { day?: { who: string } }).day?.who; } catch { /* it did not answer */ }
  if (a.status !== 200 || !who || who !== k.day?.who) return k.waiting.length;
  for (const [n, w] of k.waiting.entries()) {
    // The same key each time, so one the server took before the line went down is not counted twice.
    const r = await there(view, bodyOf(w), w.id);
    if (unreachable(r.status) || r.status === 404) return k.waiting.length - n;
    settled(home, address, w.id, r.code ? `${w.verb} of ${w.at.slice(0, 16).replace('T', ' ')} UTC was not taken: ${r.lines[0]}` : undefined);
  }
  return 0;
}

/** Runs one of the commands for the person at this computer: on the company server when it is signed in to one. */
export async function runDay(verb: DayVerb, args: string[], root: string, io: DayIo = {}): Promise<Ran> {
  if (args.includes('--as') || args.includes('--help') || args.includes('-h')) return runHere(verb, args, root, io);
  const view = away(io);
  if (!view) return hasRegistry(root) ? runHere(verb, args, root, io) : { lines: [NONE], code: 1 };
  const home = io.home ?? dataHome(), address = view.address()!, tz = io.tz ?? zone();
  const left = await sendWaiting(view, home), missed = heard(home, address).map((l) => `Not recorded earlier: ${l}`);
  if (verb !== 'clockin' && verb !== 'clockout') {
    const r = await there(view, { verb, args, tz });
    return { lines: [...missed, ...r.lines, ...(left ? [`${left} clock ${left === 1 ? 'entry waits' : 'entries wait'} on this computer and ${left === 1 ? 'is' : 'are'} not in these hours yet.`] : [])], code: r.code };
  }
  const w = newWaiting(verb, args, io.now ?? new Date(), tz);
  // After one that waits, this one waits too, so that they arrive in order.
  const r = left ? { status: 502, lines: ['earlier entries still wait'], code: 1 } : await there(view, { verb, args, tz }, w.id);
  if (!unreachable(r.status)) {
    // The day as it now stands is kept, so that the next one can be taken without the server.
    if (!r.code) await myDayThere(view, home, address, tz);
    return { lines: [...missed, ...r.lines], code: r.code };
  }
  const day = dayWith(kept(home, address));
  if (!day) return { lines: [`${r.lines[0]} Nothing was recorded.`], code: 1 };
  if (verb === 'clockin' ? day.since : !day.since) return { lines: [verb === 'clockin' ? 'refused: you are already clocked in. Try: onecrew clockout' : 'refused: you are not clocked in. Try: onecrew clockin'], code: 1 };
  wait(home, address, w);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(w.at));
  return { lines: [...missed, `clocked ${verb === 'clockin' ? 'in' : 'out'} at ${time}, kept on this computer. ${r.status === 401 ? `${r.lines[0]} It is sent once you are signed in.` : `${new URL(address).host} does not answer now; it is sent as soon as it does.`}`], code: 0 };
}

/** The day of a person already known, from this workspace's records. */
export function dayOf(root: string, p: Resolved, io: DayIo = {}): DayAnswer {
  const v = meView(root, p.employee.id, io);
  if (v.records !== 'available') return { problem: `Your hours cannot be read: ${v.records}` };
  return { day: {
    who: v.who.id, ...(v.time.clockedIn ? { since: v.time.clockedIn.since } : {}), week: v.time.week, minutes: v.time.minutes, status: v.time.status, rejected: v.time.rejected,
    leave: v.leave.map(({ from, to, kind, status }) => ({ from, to, kind, status })),
    waiting: (v.approvals?.timesheets.length ?? 0) + (v.approvals?.leave.length ?? 0),
  } };
}

/** The day of the person at this computer; nothing where there is no company to work for. */
export async function myDay(root: string, io: DayIo = {}): Promise<DayAnswer | undefined> {
  const view = away(io);
  if (view) {
    const home = io.home ?? dataHome(), address = view.address()!;
    await sendWaiting(view, home);
    return myDayThere(view, home, address, io.tz ?? zone());
  }
  if (!hasRegistry(root)) return undefined;
  let id: number | undefined;
  try { id = ((await (io.gh ?? ghAsync)('GET', 'user')) as { id?: number }).id; } catch { return { problem: 'Sign in to GitHub on this computer, so that your hours are yours: gh auth login' }; }
  const p = id === undefined ? null : resolve(root, id);
  if (!p) return { problem: 'Your GitHub account is not in the people of this company. Ask a company owner to add you.' };
  try { return dayOf(root, p, io); } catch (e) { return { problem: (e as Error).message }; }
}
