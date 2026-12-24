/**
 * Role and automation changes made away from the computer (#261, route A, stage 4). On the phone a person switches a role
 * on or off, pauses or resumes a scheduled job, or moves it to another time. The hub keeps the change as pending, with
 * what the phone saw, for that person alone. The person's computer fetches it when it next reports and makes it through
 * the same calls `onecrew role on|off` and `onecrew schedule pause|resume|edit --at` make, only if the role or job still
 * stands as the phone saw it. It tells the hub what happened, so the phone shows it.
 *
 * What the phone cannot do, by design: connect anything (a connection can need a secret, and no secret goes through the
 * phone), set up a new job (that picks an agent, a budget and a write mode), or change a role's own job (its time comes
 * from the role; switching the role on or off is the change).
 */
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../state.ts';
import { roleRows, switchRole, type Where } from '../roles/service.ts';
import { readSchedule, writeSchedule } from '../schedule/run.ts';
import { parseCadence, type Job } from '../schedule/schedule.ts';
import { inboxesOf, line } from './inbox.ts';
import { OUTCOMES, type Outcome } from './decisions.ts';

export const CHANGES = ['role-on', 'role-off', 'job-pause', 'job-resume', 'job-time'] as const;
export type ChangeAction = typeof CHANGES[number];
const KEEP = 200;
const NAME = /^[A-Za-z0-9][\w.-]{0,62}$/;
const AT = 40;

export interface Change {
  id: string;
  workspace: string;
  action: ChangeAction;
  /** The role's or job's name. */
  target: string;
  /** For `job-time`: the new time, in the schedule's words (`daily 02:00`, `every 6h`). */
  at?: string;
  /** What the phone saw: a role's state, or a job's time and whether it was paused. The computer acts only if it still holds. */
  seen: string;
  when: number;
  from: string;
  state: 'pending' | Outcome;
  detail?: string;
  settledAt?: number;
}

/** A role job and the events job are written by switching roles, so the phone changes the role, not its job. */
export const roleOwned = (check: string): boolean => check === 'role' || check === 'role-events';
export const jobSeen = (j: { at: string; paused?: boolean }): string => `${j.at}|${j.paused ? 'paused' : 'running'}`;

interface Store { version: 1; changes: Change[] }
const fileFor = (home: string, employee: string): string => join(home, 'hub', 'changes', `${employee}.json`);
const read = (home: string, employee: string): Store => ({ version: 1, changes: readJson<Partial<Store>>(fileFor(home, employee), {}).changes ?? [] });
const write = (home: string, employee: string, s: Store): void => { s.changes = s.changes.slice(-KEEP); writeJsonAtomic(fileFor(home, employee), s, 0o600); };

/**
 * Keeps one change from the phone, after checking it against the summary the hub holds for this person: the workspace,
 * role or job exists, stands as the phone saw it, and the change makes a difference.
 */
export function recordChange(home: string, employee: string, input: { workspace?: unknown; action?: unknown; target?: unknown; at?: unknown }, from: string, now = Date.now()): Change {
  if (!NAME.test(employee)) throw new Error('not an employee id');
  const action = CHANGES.find((a) => a === input.action);
  if (!action) throw new Error(`the change is one of ${CHANGES.join(', ')}`);
  const summary = inboxesOf(home, employee).find((s) => s.workspace === input.workspace);
  if (!summary) throw new Error('no Inbox from that workspace');
  let seen: string;
  let at: string | undefined;
  if (action === 'role-on' || action === 'role-off') {
    const r = summary.roles.find((x) => x.name === input.target);
    if (!r) throw new Error('that role is not in this workspace');
    if (action === 'role-on' && r.state === 'needs') throw new Error(`${r.name} needs a connection first; connect it on your computer, since a connection can need a secret and none goes through the phone`);
    if (action === 'role-on' && r.state === 'on') throw new Error(`${r.name} is already on`);
    if (action === 'role-off' && r.state !== 'on') throw new Error(`${r.name} is not on`);
    seen = r.state;
  } else {
    const j = summary.jobs.find((x) => x.id === input.target);
    if (!j) throw new Error('that job is not in this workspace');
    if (roleOwned(j.kind)) throw new Error('that job belongs to a role; switch the role on or off instead');
    if (action === 'job-pause' && j.paused) throw new Error(`${j.id} is already paused`);
    if (action === 'job-resume' && !j.paused) throw new Error(`${j.id} is not paused`);
    if (action === 'job-time') {
      at = line(input.at, AT);
      try { parseCadence(at); } catch (e) { throw new Error(`that time is not one the schedule takes: ${(e as Error).message}`); }
      if (at === j.at) throw new Error(`${j.id} already runs ${at}`);
    }
    seen = jobSeen(j);
  }
  const target = String(input.target);
  const s = read(home, employee);
  if (s.changes.some((c) => c.state === 'pending' && c.workspace === summary.workspace && c.target === target && c.action.slice(0, 4) === action.slice(0, 4))) throw new Error('you already changed that; your computer makes the change when it next reports');
  const c: Change = { id: `c-${randomBytes(4).toString('hex')}`, workspace: summary.workspace, action, target, ...(at ? { at } : {}), seen, when: now, from: line(from, 40) || 'phone', state: 'pending' };
  s.changes.push(c);
  write(home, employee, s);
  return c;
}

/** This person's changes, newest first; with `workspace`, only those still pending there. */
export function changesOf(home: string, employee: string, workspace?: string): Change[] {
  if (!NAME.test(employee)) return [];
  const all = read(home, employee).changes;
  return (workspace ? all.filter((c) => c.state === 'pending' && c.workspace === workspace) : all).slice().reverse();
}

/** Records what the computer did with one pending change. A settled change is not changed again. */
export function settleChange(home: string, employee: string, id: unknown, outcome: unknown, detail: unknown, now = Date.now()): Change {
  const s = read(home, employee);
  const c = s.changes.find((x) => x.id === id);
  if (!c) throw new Error('no such change');
  if (c.state !== 'pending') throw new Error(`that change is already ${c.state}`);
  const o = OUTCOMES.find((x) => x === outcome);
  if (!o) throw new Error(`the outcome is one of ${OUTCOMES.join(', ')}`);
  Object.assign(c, { state: o, settledAt: now, ...(detail ? { detail: line(detail, 200) } : {}) });
  write(home, employee, s);
  return c;
}

type Applied = { id: string; target: string; outcome: Outcome; detail: string };

/**
 * The computer's side: makes each pending change in this workspace, through the same calls the terminal makes, only if
 * the role or job still stands as the phone saw it. Returns each change's outcome to send back to the hub.
 */
export function applyChanges(w: Where, changes: readonly Pick<Change, 'id' | 'action' | 'target' | 'at' | 'seen'>[]): Applied[] {
  const out: Applied[] = [];
  const stale = (c: Pick<Change, 'id' | 'target'>, detail: string): void => { out.push({ id: c.id, target: c.target, outcome: 'stale', detail }); };
  for (const c of changes) {
    try {
      if (c.action === 'role-on' || c.action === 'role-off') {
        const r = roleRows(w).roles.find((x) => x.name === c.target);
        if (!r) { stale(c, 'the role is no longer here'); continue; }
        if (r.state !== c.seen) { stale(c, `the role changed since you saw it (now ${r.state})`); continue; }
        out.push({ id: c.id, target: c.target, outcome: 'applied', detail: switchRole(w, c.target, c.action === 'role-on') });
        continue;
      }
      if (c.action !== 'job-pause' && c.action !== 'job-resume' && c.action !== 'job-time') { out.push({ id: c.id, target: c.target, outcome: 'refused', detail: 'not a change this computer makes' }); continue; }
      const file = readSchedule(w.root);
      const j = file.jobs.find((x) => x.id === c.target);
      if (!j) { stale(c, 'the job is no longer in the schedule'); continue; }
      if (roleOwned(j.check)) { out.push({ id: c.id, target: c.target, outcome: 'refused', detail: 'that job belongs to a role; switch the role instead' }); continue; }
      if (jobSeen(j) !== c.seen) { stale(c, `the job changed since you saw it (now ${j.at}${j.paused ? ', paused' : ''})`); continue; }
      const next: Job = c.action === 'job-time' ? { ...j, at: String(c.at ?? '') } : { ...j, paused: c.action === 'job-pause' ? true : undefined };
      // Same shape as `onecrew schedule resume`: an unpaused job has no `paused` field.
      writeSchedule(w.root, { ...file, jobs: file.jobs.map((x) => (x.id === j.id ? JSON.parse(JSON.stringify(next)) as Job : x)) });
      out.push({ id: c.id, target: c.target, outcome: 'applied', detail: c.action === 'job-time' ? `${j.id} now runs ${next.at}` : `${j.id} ${c.action === 'job-pause' ? 'paused' : 'resumed'}` });
    } catch (e) {
      const m = (e as Error).message;
      out.push({ id: c.id, target: c.target, outcome: / is not switched on: /.test(m) ? 'refused' : 'failed', detail: m });
    }
  }
  return out;
}
