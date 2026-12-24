/**
 * Leave requests (issue 172). A person asks for a span of whole days; someone `mayApprove` allows for `leave` approves
 * or rejects it, and a rejection carries a reason. A request is never edited after it is decided: it is cancelled and
 * asked for again, and each step is kept with who took it and when.
 */
import type { Json, Storage } from '../storage/index.ts';
import { mayApprove } from './approvers.ts';

const LEAVE = 'leave';

export type LeaveStatus = 'requested' | 'approved' | 'rejected' | 'cancelled';
export interface LeaveEvent { at: string; by: string; action: LeaveStatus; reason?: string }
export interface LeaveRequest { id: string; employee: string; from: string; to: string; kind: string; days: number; workdays: number; reason?: string; status: LeaveStatus; history: LeaveEvent[] }

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function day(text: string, flag: string): number {
  const t = DATE.test(text) ? Date.parse(`${text}T00:00:00Z`) : Number.NaN;
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== text) throw new Error(`${flag} '${text}' is not a date; use YYYY-MM-DD`);
  return t;
}

/** Calendar days and Monday-to-Friday days from `from` to `to`, both included. */
export function span(from: string, to: string): { days: number; workdays: number } {
  const a = day(from, '--from');
  const b = day(to, '--to');
  if (b < a) throw new Error(`refused: leave cannot end (${to}) before it starts (${from})`);
  const days = (b - a) / 864e5 + 1;
  if (days > 366) throw new Error('refused: a leave request covers at most a year; ask for longer leave in parts');
  let workdays = 0;
  for (let t = a; t <= b; t += 864e5) { const w = new Date(t).getUTCDay(); if (w !== 0 && w !== 6) workdays++; }
  return { days, workdays };
}

export const requestsOf = (store: Storage, employee?: string): LeaveRequest[] =>
  store.keys(LEAVE, employee ? `${employee}.` : undefined).map((k) => store.get(LEAVE, k) as unknown as LeaveRequest)
    .filter((r) => r && (!employee || r.employee === employee)).sort((x, y) => x.from.localeCompare(y.from) || x.id.localeCompare(y.id));

function find(store: Storage, id: string): LeaveRequest {
  const r = store.get(LEAVE, id) as unknown as LeaveRequest | undefined;
  if (!r) throw new Error(`refused: there is no leave request ${id}. Try: onecrew hr leave list, which shows each request's id`);
  return r;
}

/** Asks for leave. Refused when it overlaps the person's own leave that is requested or approved. */
export function requestLeave(store: Storage, employee: string, ask: { from: string; to: string; kind?: string; reason?: string }, now: Date): LeaveRequest {
  const { days, workdays } = span(ask.from, ask.to);
  const kind = (ask.kind ?? 'leave').trim();
  if (!/^[A-Za-z][A-Za-z -]{0,39}$/.test(kind)) throw new Error(`'${kind}' is not a kind of leave: a word or two, such as annual or sick`);
  return store.transaction((tx) => {
    const clash = requestsOf(tx, employee).find((r) => (r.status === 'requested' || r.status === 'approved') && r.from <= ask.to && r.to >= ask.from);
    if (clash) throw new Error(`refused: ${ask.from} to ${ask.to} overlaps ${employee}'s ${clash.status} leave ${clash.from} to ${clash.to} (${clash.id}). Cancel that one first: onecrew hr leave cancel ${clash.id}`);
    const id = `${employee}.${iso(now).replace(/[-:]/g, '')}`;
    if (tx.get(LEAVE, id)) throw new Error('refused: a request was made this same second; ask again in a moment');
    const r: LeaveRequest = { id, employee, from: ask.from, to: ask.to, kind, days, workdays, ...(ask.reason?.trim() ? { reason: ask.reason.trim() } : {}), status: 'requested', history: [{ at: iso(now), by: employee, action: 'requested' }] };
    tx.put(LEAVE, id, r as unknown as Json);
    return r;
  });
}

/** Approves or rejects a requested leave, as someone allowed to approve the person's leave; a rejection needs a reason. */
export function decideLeave(store: Storage, root: string, approver: string, id: string, action: 'approved' | 'rejected', now: Date, reason?: string): { request: LeaveRequest; because: string } {
  if (action === 'rejected' && !reason?.trim()) throw new Error(`refused: a rejection needs a reason the person can act on. Try: onecrew hr leave reject ${id} --reason "..."`);
  return store.transaction((tx) => {
    const r = find(tx, id);
    const allowed = mayApprove(root, approver, r.employee, 'leave');
    if (r.status !== 'requested') throw new Error(`refused: leave ${id} is ${r.status}, so there is nothing to ${action === 'approved' ? 'approve' : 'reject'}`);
    const next: LeaveRequest = { ...r, status: action, history: [...r.history, { at: iso(now), by: allowed.approver.employee.id, action, ...(reason?.trim() ? { reason: reason.trim() } : {}) }] };
    tx.put(LEAVE, id, next as unknown as Json);
    return { request: next, because: allowed.because };
  });
}

/** Withdraws one's own leave: a request, or approved leave that has not started yet (`today` in the person's zone). */
export function cancelLeave(store: Storage, employee: string, id: string, now: Date, today: string): LeaveRequest {
  return store.transaction((tx) => {
    const r = find(tx, id);
    if (r.employee !== employee) throw new Error(`refused: leave ${id} is ${r.employee}'s; only they can cancel it`);
    if (r.status !== 'requested' && r.status !== 'approved') throw new Error(`refused: leave ${id} is already ${r.status}`);
    if (r.status === 'approved' && r.from <= today) throw new Error(`refused: approved leave ${id} started on ${r.from}; ask whoever approved it to record a change`);
    const next: LeaveRequest = { ...r, status: 'cancelled', history: [...r.history, { at: iso(now), by: employee, action: 'cancelled' }] };
    tx.put(LEAVE, id, next as unknown as Json);
    return next;
  });
}

/** Every requested leave that `approver` may decide, soonest first. */
export function leavePendingFor(store: Storage, root: string, approver: string): LeaveRequest[] {
  return requestsOf(store).filter((r) => r.status === 'requested')
    .filter((r) => { try { mayApprove(root, approver, r.employee, 'leave'); return true; } catch { return false; } });
}
