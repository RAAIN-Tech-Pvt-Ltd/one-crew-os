/** `onecrew me`: one person's view, for the terminal, the browser terminal and agents. */
import { cappedLine } from './access.ts';
import { proveActor } from './signin-rule.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { meView, type MeView } from './me.ts';
import { hours } from './time-cli.ts';
import { localTime } from './time.ts';

export const ME_HELP = `onecrew me [--as <id>] [--json]   your hours, leave, what waits for your decision, and what you can reach

Without --as it is whoever is signed in: on the company server this computer is connected to, else on GitHub.
--as must be an active employee in the registry. Each part is shown only when your identity, your teams' grants in the
org snapshot or your authority profile gives it to you: approvals for someone who may approve a timesheet or leave,
decisions for a profile that approves them, people for a company owner, auditor, department lead or manager. Your
job title is shown and changes nothing.`;

export interface Io { home?: string; env?: NodeJS.ProcessEnv; now?: Date; tz?: string; api?: GitHubApi }

export function render(v: MeView, tz: string): string[] {
  const out: string[] = [];
  out.push(`${v.who.id}, ${v.who.position} in ${v.who.department} (${v.who.authority})${v.who.manager ? `, reports to ${v.who.manager}` : ''}`);
  out.push('', 'Your time');
  if (v.records !== 'available') out.push(`  hours and leave cannot be read: ${v.records}`);
  else {
    out.push(v.time.clockedIn ? `  clocked in since ${localTime(new Date(v.time.clockedIn.since), tz)}` : '  not clocked in');
    out.push(`  week of ${v.time.week}: ${hours(v.time.minutes)}, ${v.time.status}`);
    for (const w of v.time.rejected) out.push(`  the week of ${w} was rejected: onecrew timesheet --week ${w} --as ${v.who.id} shows why`);
    out.push(...(v.leave.length ? v.leave.map((l) => `  ${l.kind} ${l.from} to ${l.to}, ${l.status}`) : ['  no leave coming up']));
  }
  if (v.approvals) {
    const n = v.approvals.timesheets.length + v.approvals.leave.length;
    out.push('', n ? `Waiting for your decision (${n})` : 'Waiting for your decision: nothing');
    for (const t of v.approvals.timesheets) out.push(`  timesheet: ${t.employee}, week of ${t.week}, ${hours(t.minutes)}  (onecrew timesheet approve ${t.employee} --week ${t.week} --as ${v.who.id})`);
    for (const l of v.approvals.leave) out.push(`  leave: ${l.employee}, ${l.from} to ${l.to}  (onecrew hr leave approve ${l.id} --as ${v.who.id})`);
  }
  if (v.decisions) {
    out.push('', v.decisions.length ? `Decisions you may approve (${v.decisions.length})` : 'Decisions you may approve: none proposed');
    for (const d of v.decisions) out.push(`  ${d.id}  ${d.action}: ${d.title}`);
  }
  if (v.people) {
    const scope = v.people.scope === 'company' ? 'the company' : v.people.scope === 'department' ? `${v.who.department}` : 'your reports';
    out.push('', `People in ${scope} (${v.people.names.length})`);
    if (v.people.scope === 'company') out.push(...Object.entries(v.people.byDepartment).sort().map(([d, n]) => `  ${d}: ${n}`));
    else out.push(`  ${v.people.names.join(', ') || 'nobody yet'}`);
  }
  out.push('', `Repositories you may reach (${v.access.repos.length})`);
  if (!v.access.snapshotAt) out.push('  no org snapshot is imported, so no repository is granted: onecrew company people import <org-snapshot.json>');
  else {
    out.push(...(v.access.repos.length ? v.access.repos.map((r) => `  ${r.repo}  ${r.permission}`) : ['  none']));
    out.push(...v.access.capped.map((c) => `  held below GitHub: ${cappedLine(c)}`));
    out.push(`  from the org snapshot of ${v.access.snapshotAt.slice(0, 10)}${v.access.stale ? ', more than a week old: import a newer one' : ''}`);
  }
  return out;
}

/** Runs `me`. Exit 1 when --as is missing or is not an active employee. */
export function meCommand(args: string[], root: string, io: Io = {}): { lines: string[]; code: number } {
  if (args.includes('--help') || args.includes('-h')) return { lines: [ME_HELP], code: 0 };
  const i = args.indexOf('--as');
  const as = i >= 0 ? args[i + 1] : undefined;
  if (!as || as.startsWith('--')) return { lines: ['me needs --as <your id>, an active employee in the registry, because what it shows depends on who you are'], code: 1 };
  const extra = args.filter((a, j) => a !== '--json' && a !== '--as' && args[j - 1] !== '--as');
  if (extra.length) return { lines: [`me takes no '${extra[0]}'.\n${ME_HELP}`], code: 1 };
  const tz = io.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
  try {
    const v = meView(root, proveActor(root, as, io.api ?? ghApi)!, { ...io, tz });
    return { lines: args.includes('--json') ? [JSON.stringify(v, null, 2)] : render(v, tz), code: 0 };
  } catch (e) { return { lines: [(e as Error).message], code: 1 }; }
}
