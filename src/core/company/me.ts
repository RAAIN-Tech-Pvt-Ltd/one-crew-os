/**
 * `onecrew me`: one person's view, assembled from what they can actually reach. Each part appears only when
 * the person's verified identity, team grants or authority profile gives it to them: their own time and leave, the
 * timesheets, leave and decisions waiting for their decision, the repositories their teams grant, and the people they
 * look after. The job title is shown, and decides nothing.
 */
import type { Capped } from './access.ts';
import { mayApprove } from './approvers.ts';
import { authorities, authorityFor, list as decisions } from './decisions.ts';
import { leavePendingFor, requestsOf, type LeaveRequest } from './leave.ts';
import { sameDepartment } from './department-list.ts';
import { departmentName } from './departments.ts';
import { AUDITOR, employees, snapshot, verified, type Employee, type Permission, type Resolved } from './people.ts';
import { withRecords } from './records.ts';
import { localDate, minutesOf, mondayOf, openSession, pendingFor, sessionsOf, weekRecord, weeksIn, type Session, type WeekStatus } from './time.ts';
import { STALE_DAYS } from '../knowledge/scope.ts';

export interface MeView {
  who: { id: string; position: string; department: string; authority: string; manager: string | null; teams: string[] };
  /** The repositories they may reach (GitHub's grants held to the scope policy), and the grants the policy lowered. */
  access: { snapshotAt: string | null; stale: boolean; repos: Array<{ repo: string; permission: Permission }>; capped: Capped[] };
  time: { clockedIn: { session: string; since: string } | null; week: string; minutes: number; status: WeekStatus; rejected: string[] };
  leave: Array<Pick<LeaveRequest, 'id' | 'from' | 'to' | 'kind' | 'status'>>;
  /** Present only for someone who may approve at least one other person's timesheet or leave. */
  approvals?: { timesheets: Array<{ employee: string; week: string; minutes: number }>; leave: Array<{ id: string; employee: string; from: string; to: string }> };
  /** Proposed decisions this person's profile may approve; absent for someone who approves none. */
  decisions?: Array<{ id: string; title: string; action: string }>;
  /** The people this person looks after: everyone for a company owner or auditor, their department for a lead, their reports for a manager. */
  people?: { scope: 'company' | 'department' | 'reports'; byDepartment: Record<string, number>; names: string[] };
  records: 'available' | string;
}

/** Whether `me` may approve anyone's timesheet or leave: the gate on the approvals part. */
const approvesAnyone = (root: string, me: string): boolean =>
  employees(root).some((e) => e.id !== me && e.status === 'active' && (['timesheet', 'leave'] as const).some((a) => { try { mayApprove(root, me, e.id, a); return true; } catch { return false; } }));

function decisionsFor(root: string, r: Resolved): MeView['decisions'] {
  if (r.authority === AUDITOR) return undefined;
  const mine = decisions(root).filter((d) => d.status === 'proposed' && d.proposedBy !== r.employee.id).filter((d) => {
    const needs = authorityFor(root, d.action);
    return !needs || needs.includes(r.authority);
  });
  // Whether the profile approves any kind of decision decides whether the part is shown, not whether one waits now.
  const any = Object.entries(authorities(root).table).some(([action, profiles]) => action !== 'timesheet' && action !== 'leave' && profiles.includes(r.authority));
  return any ? mine.map((d) => ({ id: d.id, title: d.title, action: d.action })) : undefined;
}

function peopleFor(root: string, r: Resolved): MeView['people'] {
  const all = employees(root).filter((e) => e.status !== 'offboarded' && e.id !== r.employee.id);
  const scope = r.authority === 'company_owner' || r.authority === AUDITOR ? 'company' : r.authority === 'department_lead' ? 'department' : all.some((e) => e.manager === r.employee.id) ? 'reports' : undefined;
  if (!scope) return undefined;
  const mine: Employee[] = all.filter((e) => scope === 'company' || (scope === 'department' ? sameDepartment(e.department, r.department) || e.manager === r.employee.id : e.manager === r.employee.id));
  const byDepartment: Record<string, number> = {};
  for (const e of mine) { const d = departmentName(root, e.department); byDepartment[d] = (byDepartment[d] ?? 0) + 1; }
  return { scope, byDepartment, names: mine.map((e) => e.id).sort() };
}

/** Builds the view. Refuses when the person is not an active employee in the registry. */
export function meView(root: string, as: string | undefined, o: { home?: string; env?: NodeJS.ProcessEnv; now?: Date; tz?: string } = {}): MeView {
  const r = verified(root, as)!;
  const me = r.employee.id;
  const now = o.now ?? new Date();
  const tz = o.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
  const snap = snapshot(root);
  const age = snap ? (now.getTime() - Date.parse(snap.importedAt)) / 864e5 : Number.POSITIVE_INFINITY;
  const week = mondayOf(localDate(now, tz));
  const view: MeView = {
    who: { id: me, position: r.employee.position, department: departmentName(root, r.department), authority: r.authority, manager: r.employee.manager ?? null, teams: r.teams },
    access: { snapshotAt: snap?.importedAt ?? null, stale: snap ? !(age <= STALE_DAYS) : false, repos: Object.entries(r.access).map(([repo, permission]) => ({ repo, permission })).sort((a, b) => a.repo.localeCompare(b.repo)), capped: r.capped },
    time: { clockedIn: null, week, minutes: 0, status: 'open', rejected: [] },
    leave: [],
    records: 'available',
  };
  const approver = approvesAnyone(root, me);
  // Records are read only where the plan keeps them; a refusal there (an unset server address) is shown, not thrown,
  // so the rest of the view still answers.
  try {
    withRecords(root, ['attendance', 'timesheets'], (st) => {
      const open: Session | undefined = openSession(st, me);
      view.time = {
        clockedIn: open ? { session: open.id, since: open.in } : null,
        week,
        minutes: sessionsOf(st, me, week).reduce((n, s) => n + minutesOf(s), 0),
        status: weekRecord(st, me, week).status,
        rejected: weeksIn(st, me, 'rejected'),
      };
      if (approver) view.approvals = { timesheets: pendingFor(st, root, me).map((w) => ({ employee: w.employee, week: w.week, minutes: w.minutes })), leave: [] };
    }, o);
    withRecords(root, 'leave', (st) => {
      const today = localDate(now, tz);
      view.leave = requestsOf(st, me).filter((l) => l.to >= today && (l.status === 'requested' || l.status === 'approved')).map(({ id, from, to, kind, status }) => ({ id, from, to, kind, status }));
      if (view.approvals) view.approvals.leave = leavePendingFor(st, root, me).map((l) => ({ id: l.id, employee: l.employee, from: l.from, to: l.to }));
    }, o);
  } catch (e) {
    view.records = (e as Error).message.replace(/^refused: /, '');
    if (approver) view.approvals ??= { timesheets: [], leave: [] };
  }
  const d = decisionsFor(root, r);
  if (d) view.decisions = d;
  const p = peopleFor(root, r);
  if (p) view.people = p;
  return view;
}

