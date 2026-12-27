/**
 * Clocking in and out, and the weekly timesheet built from it. A session is one stretch of work with the
 * time it started and ended, taken from this computer's clock, and the time zone it was recorded in. A week runs Monday
 * to Sunday in that zone. A week is submitted by its owner and approved or rejected by someone `mayApprove` allows. An
 * approved week is never overwritten: a correction keeps the old value with who changed it and why, and sends the week
 * back for approval.
 */
import type { Json, Storage } from '../storage/index.ts';
import { mayApprove } from './approvers.ts';

export const MAX_SESSION_MS = 24 * 60 * 60 * 1000;
const ATTENDANCE = 'attendance';
const OPEN = 'attendance-open';
const WEEKS = 'timesheets';

export interface Correction { at: string; by: string; field: 'in' | 'out'; from: string | null; to: string; reason: string }
export interface Session { id: string; employee: string; in: string; out?: string; project?: string; tz: string; clock: 'this computer' | 'their computer, sent later'; corrections: Correction[] }
export type WeekStatus = 'open' | 'submitted' | 'approved' | 'rejected';
export interface WeekEvent { at: string; by: string; action: 'submitted' | 'approved' | 'rejected' | 'reopened'; minutes: number; reason?: string }
export interface Week { employee: string; week: string; status: WeekStatus; history: WeekEvent[] }
export interface Clock { now: Date; tz: string; /** The time came from a computer that was offline then. */ later?: boolean }

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
const stamp = (d: Date) => iso(d).replace(/[-:]/g, '');
const asJson = (v: unknown) => v as Json;

/** The calendar date of an instant in a time zone, as YYYY-MM-DD. */
export function localDate(at: Date, tz: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** The time of day of an instant in a time zone, as HH:MM. */
export function localTime(at: Date, tz: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
}

/** The Monday on or before a date, both YYYY-MM-DD. */
export function mondayOf(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
}

/** Whether YYYY-MM-DD is a day of the calendar: 2026-02-30 is not, though a Date takes it for March. */
const realDate = (text: string): boolean => { const t = Date.parse(`${text}T00:00:00Z`); return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === text; };

/** Checks a week given on the command line: any date in it, answered as its Monday. */
export function weekOf(text: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !realDate(text)) throw new Error(`'${text}' is not a date; give the week as YYYY-MM-DD, any day in it`);
  return mondayOf(text);
}

const offsetMs = (at: number, tz: string): number => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - Math.floor(at / 1000) * 1000;
};

/** A wall-clock time on a date in a zone, as an instant. HH:MM, or a full ISO time with its offset. */
export function atLocal(date: string, text: string, tz: string): Date {
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    if (!/(Z|[+-]\d{2}:?\d{2})$/.test(text) || Number.isNaN(Date.parse(text))) throw new Error(`'${text}' is not a time with its offset, e.g. 2026-12-18T17:30+05:45`);
    return new Date(Date.parse(text));
  }
  const m = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`'${text}' is not a time of day; use HH:MM, or a full time such as 2026-12-18T17:30+05:45`);
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const guess = Date.UTC(y, mo - 1, d, Number(m[1]), Number(m[2]));
  const first = guess - offsetMs(guess, tz);
  return new Date(guess - offsetMs(first, tz));
}

export const minutesOf = (s: Session): number => (s.out ? Math.round((Date.parse(s.out) - Date.parse(s.in)) / 60000) : 0);
export const weekOfSession = (s: Session): string => mondayOf(localDate(new Date(s.in), s.tz));

export function sessionsOf(store: Storage, employee: string, week?: string): Session[] {
  return store.keys(ATTENDANCE, `${employee}.`).map((k) => store.get(ATTENDANCE, k) as unknown as Session)
    .filter((s) => s && s.employee === employee && (!week || weekOfSession(s) === week))
    .sort((a, b) => a.in.localeCompare(b.in));
}

export const openSession = (store: Storage, employee: string): Session | undefined => {
  const p = store.get(OPEN, employee) as { session?: string } | undefined;
  return p?.session ? (store.get(ATTENDANCE, p.session) as unknown as Session | undefined) : undefined;
};

export function weekRecord(store: Storage, employee: string, week: string): Week {
  return (store.get(WEEKS, `${employee}.${week}`) as unknown as Week | undefined) ?? { employee, week, status: 'open', history: [] };
}

const weekMinutes = (store: Storage, employee: string, week: string) => sessionsOf(store, employee, week).reduce((n, s) => n + minutesOf(s), 0);

function refuseClosedWeek(store: Storage, employee: string, week: string, what: string): void {
  const w = weekRecord(store, employee, week);
  if (w.status === 'submitted' || w.status === 'approved') throw new Error(`refused: the week of ${week} is ${w.status}, so ${what} would change hours already sent for approval. A rejected week opens again; a past session is changed with: onecrew timesheet correct <session> --reason "..."`);
}

/** Starts a session now. Refused while one is open, or in a week already sent for approval. */
export function clockIn(store: Storage, employee: string, clock: Clock, project?: string): Session {
  return store.transaction((tx) => {
    const open = openSession(tx, employee);
    if (open) throw new Error(`refused: ${employee} is already clocked in since ${localTime(new Date(open.in), open.tz)} on ${localDate(new Date(open.in), open.tz)} (session ${open.id}). Try: onecrew clockout`);
    if (project !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(project)) throw new Error(`'${project}' is not a project name: letters, digits, dot, dash, slash and underscore`);
    const now = clock.now;
    refuseClosedWeek(tx, employee, mondayOf(localDate(now, clock.tz)), 'clocking in');
    const id = `${employee}.${stamp(now)}`;
    if (tx.get(ATTENDANCE, id)) throw new Error(`refused: a session ${id} already exists; clock in again in a second`);
    const s: Session = { id, employee, in: iso(now), tz: clock.tz, clock: clock.later ? 'their computer, sent later' : 'this computer', corrections: [], ...(project ? { project } : {}) };
    tx.put(ATTENDANCE, id, asJson(s));
    tx.put(OPEN, employee, { session: id });
    return s;
  });
}

/** Ends the open session now. A session over 24 hours is refused: it is corrected with a reason instead. */
export function clockOut(store: Storage, employee: string, clock: Clock): Session {
  return store.transaction((tx) => {
    const s = openSession(tx, employee);
    if (!s) throw new Error(`refused: ${employee} is not clocked in. Try: onecrew clockin`);
    const ms = clock.now.getTime() - Date.parse(s.in);
    if (ms <= 0) throw new Error(`refused: this computer's clock (${iso(clock.now)}) is before the session started (${s.in}); check the clock, or correct it: onecrew timesheet correct ${s.id} --out HH:MM --reason "..."`);
    if (ms > MAX_SESSION_MS) throw new Error(`refused: session ${s.id} started more than 24 hours ago, so it was not one stretch of work. Correct it with the time you stopped: onecrew timesheet correct ${s.id} --out HH:MM --reason "forgot to clock out"`);
    const done: Session = { ...s, out: iso(clock.now), ...(clock.later ? { clock: 'their computer, sent later' as const } : {}) };
    tx.put(ATTENDANCE, s.id, asJson(done));
    tx.delete(OPEN, employee);
    return done;
  });
}

/** Sends a week for approval. Refused with a session still open in it, or with no hours. */
export function submitWeek(store: Storage, employee: string, week: string, clock: Clock): Week {
  return store.transaction((tx) => {
    const w = weekRecord(tx, employee, week);
    if (w.status === 'submitted' || w.status === 'approved') throw new Error(`refused: the week of ${week} is already ${w.status}`);
    const open = openSession(tx, employee);
    if (open && weekOfSession(open) === week) throw new Error(`refused: session ${open.id} in the week of ${week} is still open. Try: onecrew clockout, then submit`);
    const minutes = weekMinutes(tx, employee, week);
    if (!minutes) throw new Error(`refused: the week of ${week} has no recorded hours to submit`);
    const next: Week = { ...w, status: 'submitted', history: [...w.history, { at: iso(clock.now), by: employee, action: 'submitted', minutes }] };
    tx.put(WEEKS, `${employee}.${week}`, asJson(next));
    return next;
  });
}

/** Approves or rejects a submitted week, as someone allowed to; a rejection needs a reason. */
export function decideWeek(store: Storage, root: string, approver: string, employee: string, week: string, action: 'approved' | 'rejected', clock: Clock, reason?: string): { week: Week; because: string } {
  const allowed = mayApprove(root, approver, employee, 'timesheet');
  if (action === 'rejected' && !reason?.trim()) throw new Error(`refused: a rejection needs a reason the person can act on. Try: onecrew timesheet reject ${employee} --week ${week} --reason "..."`);
  return store.transaction((tx) => {
    const w = weekRecord(tx, employee, week);
    if (w.status !== 'submitted') throw new Error(`refused: the week of ${week} for ${employee} is ${w.status}, not submitted, so there is nothing to ${action === 'approved' ? 'approve' : 'reject'}`);
    const minutes = weekMinutes(tx, employee, week);
    const next: Week = { ...w, status: action, history: [...w.history, { at: iso(clock.now), by: allowed.approver.employee.id, action, minutes, ...(reason ? { reason: reason.trim() } : {}) }] };
    tx.put(WEEKS, `${employee}.${week}`, asJson(next));
    return { week: next, because: allowed.because };
  });
}

/**
 * Changes when a session started or ended, by its owner or by someone who may approve their timesheet, with a reason.
 * The old value is kept. A session in a submitted or approved week sends that week back for approval.
 */
export function correctSession(store: Storage, root: string, by: string, sessionId: string, change: { in?: string; out?: string }, reason: string, clock: Clock): { session: Session; reopened?: string } {
  if (!reason.trim()) throw new Error('refused: a correction needs --reason, which is kept with the change');
  if (!change.in && !change.out) throw new Error('refused: say what to correct with --in HH:MM, --out HH:MM or both');
  return store.transaction((tx) => {
    const s = tx.get(ATTENDANCE, sessionId) as unknown as Session | undefined;
    if (!s) throw new Error(`refused: there is no session ${sessionId}. Try: onecrew timesheet, which lists each session's id`);
    if (by !== s.employee) mayApprove(root, by, s.employee, 'timesheet');
    const date = localDate(new Date(s.in), s.tz);
    const next: Session = { ...s, corrections: [...s.corrections] };
    for (const field of ['in', 'out'] as const) {
      const text = change[field];
      if (!text) continue;
      const to = iso(atLocal(date, text, s.tz));
      next.corrections.push({ at: iso(clock.now), by, field, from: s[field] ?? null, to, reason: reason.trim() });
      next[field] = to;
    }
    if (Date.parse(next.in) > clock.now.getTime()) throw new Error(`refused: the session would start in the future (${next.in})`);
    if (next.out) {
      const ms = Date.parse(next.out) - Date.parse(next.in);
      if (ms <= 0) throw new Error(`refused: the session would end (${next.out}) at or before it starts (${next.in}). For a shift past midnight give the full time, e.g. --out ${localDate(new Date(Date.parse(next.in) + 864e5), s.tz)}T02:00`);
      if (ms > MAX_SESSION_MS) throw new Error('refused: a session longer than 24 hours is not one stretch of work; record it as separate sessions');
      if (Date.parse(next.out) > clock.now.getTime()) throw new Error(`refused: the session would end in the future (${next.out})`);
    }
    const end = next.out ? Date.parse(next.out) : clock.now.getTime();
    const clash = sessionsOf(tx, s.employee).find((o) => o.id !== s.id && Date.parse(o.in) < end && (o.out ? Date.parse(o.out) : clock.now.getTime()) > Date.parse(next.in));
    if (clash) throw new Error(`refused: the corrected session would overlap session ${clash.id} (${localTime(new Date(clash.in), clash.tz)}${clash.out ? `-${localTime(new Date(clash.out), clash.tz)}` : ', still open'})`);
    tx.put(ATTENDANCE, s.id, asJson(next));
    if (next.out && !s.out) tx.delete(OPEN, s.employee);
    let reopened: string | undefined;
    for (const week of new Set([weekOfSession(s), weekOfSession(next)])) {
      const w = weekRecord(tx, s.employee, week);
      if (w.status !== 'submitted' && w.status !== 'approved') continue;
      const event: WeekEvent = { at: iso(clock.now), by, action: 'reopened', minutes: weekMinutes(tx, s.employee, week), reason: `session ${s.id} corrected: ${reason.trim()}` };
      tx.put(WEEKS, `${s.employee}.${week}`, asJson({ ...w, status: 'submitted', history: [...w.history, event] }));
      reopened = week;
    }
    return { session: next, reopened };
  });
}

/** Every submitted week that `approver` may approve, oldest first. */
export function pendingFor(store: Storage, root: string, approver: string): Array<Week & { minutes: number }> {
  return store.keys(WEEKS).map((k) => store.get(WEEKS, k) as unknown as Week)
    .filter((w) => w?.status === 'submitted')
    .filter((w) => { try { mayApprove(root, approver, w.employee, 'timesheet'); return true; } catch { return false; } })
    .map((w) => ({ ...w, minutes: weekMinutes(store, w.employee, w.week) }))
    .sort((a, b) => a.week.localeCompare(b.week) || a.employee.localeCompare(b.employee));
}

/** The weeks of one person in a given status, newest first. */
export function weeksIn(store: Storage, employee: string, status: WeekStatus): string[] {
  return store.keys(WEEKS, `${employee}.`).map((k) => store.get(WEEKS, k) as unknown as Week)
    .filter((w) => w?.employee === employee && w.status === status).map((w) => w.week).sort().reverse();
}
