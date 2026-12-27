/** `onecrew clockin`, `onecrew clockout` and `onecrew timesheet`: the same commands for the terminal, the browser terminal and agents. */
import { proveActor } from './signin-rule.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { mayApprove, waitsFor } from './approvers.ts';
import { verified } from './people.ts';
import { withRecords, type RecordKind } from './records.ts';
import { clockIn, clockOut, correctSession, decideWeek, localDate, localTime, minutesOf, mondayOf, openSession, pendingFor, sessionsOf, submitWeek, weekOf, weekRecord, weeksIn, type Clock, type Session } from './time.ts';

export const TIME_HELP = `onecrew clockin [--project <name>]                start a session now, as whoever is signed in
onecrew clockout                                  end the open session now
onecrew timesheet [--week YYYY-MM-DD] [--for <id>] --as <id> [--json]   a week's sessions and hours
onecrew timesheet submit [--week YYYY-MM-DD] --as <id>                  send a week for approval
onecrew timesheet approve <id> [--week YYYY-MM-DD] --as <id>
onecrew timesheet reject <id> [--week YYYY-MM-DD] --reason "..." --as <id>
onecrew timesheet correct <session> [--in HH:MM] [--out HH:MM] --reason "..." --as <id>
onecrew timesheet pending --as <id>               weeks waiting for your approval
onecrew timesheet status --as <id>                whether you are clocked in

Without --as you are who you signed in as, on your company's server when this computer is connected to one (onecrew
host connect), else on GitHub. --as <id> names somebody by hand, in this workspace's own records.
Times come from the clock of where they are kept, and each session records its time zone; a week runs Monday to Sunday there.
It must be an active employee in the registry. A week is approved by the person's manager, or by a company owner,
or by a department lead of their department (.onecrew/company/authority.json can change who), never by its owner.
A correction keeps the old time, who changed it and why, and sends an approved week back for approval. Records are
kept where the storage plan says (SQLite under the onecrew data folder by default), never in the repository.`;

export interface Io { home?: string; env?: NodeJS.ProcessEnv; now?: Date; tz?: string; api?: GitHubApi; /** Whose clock it is, for the answer; this computer's when not said. */ clock?: string }

type Result = { lines: string[]; code: number };
const fail = (text: string): Result => ({ lines: [text], code: 1 });
const TIME: RecordKind[] = ['attendance', 'timesheets'];
const VALUED = new Set(['--as', '--week', '--for', '--project', '--reason', '--in', '--out']);

function parse(args: string[]): { flags: Record<string, string | undefined>; words: string[]; json: boolean; missing?: string } {
  const flags: Record<string, string | undefined> = {};
  const words: string[] = [];
  let missing: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (VALUED.has(a)) { const v = args[i + 1]; if (v === undefined || v.startsWith('--')) missing ??= a; else { flags[a] = v; i++; } }
    else if (a !== '--json') words.push(a);
  }
  return { flags, words, json: args.includes('--json'), missing };
}

export const hours = (minutes: number): string => `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;

function sessionLine(s: Session): string {
  const at = new Date(s.in);
  const end = s.out ? localTime(new Date(s.out), s.tz) : 'still open';
  const fixed = s.corrections.length ? `, corrected ${s.corrections.length}x` : '';
  return `  ${localDate(at, s.tz)}  ${localTime(at, s.tz)}-${end}  ${s.out ? hours(minutesOf(s)) : ''}${s.project ? `  ${s.project}` : ''}  (${s.id}${fixed})`;
}

function clockFrom(io: Io): Clock { return { now: io.now ?? new Date(), tz: io.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC' }; }

/** Runs clockin, clockout or timesheet. Exit 1 on a refusal; nothing is changed when one is printed. */
export function timeCommand(verb: 'clockin' | 'clockout' | 'timesheet', args: string[], root: string, io: Io = {}): Result {
  if (args.includes('--help') || args.includes('-h')) return { lines: [TIME_HELP], code: 0 };
  const { flags, words, json, missing } = parse(args);
  if (missing) return fail(`${missing} needs a value. ${TIME_HELP.split('\n').find((l) => l.includes(missing)) ?? ''}`.trim());
  if (!flags['--as']) return fail(`${verb} needs --as <your id>, an active employee in the registry, because time records belong to a person`);
  const clock = clockFrom(io);
  const records = { home: io.home, env: io.env };
  try {
    const me = verified(root, proveActor(root, flags['--as'], io.api ?? ghApi))!.employee.id;
    if (verb === 'clockin') {
      const s = withRecords(root, TIME, (st) => clockIn(st, me, clock, flags['--project']), records);
      return { lines: [`clocked in at ${localTime(new Date(s.in), s.tz)} (${s.tz}, ${io.clock ?? "this computer's clock"})${s.project ? ` on ${s.project}` : ''}. Session ${s.id}`], code: 0 };
    }
    if (verb === 'clockout') {
      const s = withRecords(root, TIME, (st) => clockOut(st, me, clock), records);
      return { lines: [`clocked out at ${localTime(new Date(s.out!), s.tz)}: ${hours(minutesOf(s))} since ${localTime(new Date(s.in), s.tz)}. Session ${s.id}`], code: 0 };
    }
    const [sub, target] = words;
    const week = flags['--week'] ? weekOf(flags['--week']) : mondayOf(localDate(clock.now, clock.tz));
    if (!sub || sub === 'show') {
      const who = flags['--for'] ?? me;
      if (who !== me) mayApprove(root, me, who, 'timesheet');
      return withRecords(root, TIME, (st) => {
        const sessions = sessionsOf(st, who, week);
        const w = weekRecord(st, who, week);
        const total = sessions.reduce((n, s) => n + minutesOf(s), 0);
        if (json) return { lines: [JSON.stringify({ employee: who, week, status: w.status, minutes: total, sessions, history: w.history }, null, 2)], code: 0 };
        const last = w.history[w.history.length - 1];
        return { lines: [
          `${who}, week of ${week}: ${hours(total)}, ${w.status}${last ? ` (${last.action} by ${last.by}${last.reason ? `: ${last.reason}` : ''})` : ''}`,
          ...(sessions.length ? sessions.map(sessionLine) : ['  no sessions recorded this week']),
          ...(w.status === 'open' && who === me && total ? [`send it for approval: onecrew timesheet submit --week ${week} --as ${me}`] : []),
        ], code: 0 };
      }, records);
    }
    if (sub === 'submit') {
      const w = withRecords(root, TIME, (st) => submitWeek(st, me, week, clock), records);
      return { lines: [`submitted the week of ${week}: ${hours(w.history[w.history.length - 1]!.minutes)}. ${waitsFor(root, me, 'timesheet')}`], code: 0 };
    }
    if (sub === 'approve' || sub === 'reject') {
      if (!target) return fail(`timesheet ${sub} needs whose week: onecrew timesheet ${sub} <id> --as ${me}`);
      const action = sub === 'approve' ? 'approved' : 'rejected';
      return withRecords(root, TIME, (st) => {
        let wk = week;
        if (!flags['--week']) {
          const waiting = weeksIn(st, target, 'submitted');
          if (waiting.length > 1) throw new Error(`refused: ${target} has ${waiting.length} weeks submitted (${waiting.join(', ')}); name one with --week`);
          if (waiting.length === 1) wk = waiting[0]!;
        }
        const r = decideWeek(st, root, me, target, wk, action, clock, flags['--reason']);
        return { lines: [`${action} ${target}'s week of ${wk} (${hours(r.week.history[r.week.history.length - 1]!.minutes)}), because ${r.because}`], code: 0 };
      }, records);
    }
    if (sub === 'correct') {
      if (!target) return fail(`timesheet correct needs a session id; onecrew timesheet --as ${me} lists them`);
      const r = withRecords(root, TIME, (st) => correctSession(st, root, me, target, { in: flags['--in'], out: flags['--out'] }, flags['--reason'] ?? '', clock), records);
      const s = r.session;
      return { lines: [
        `corrected session ${s.id}: now ${localTime(new Date(s.in), s.tz)}-${s.out ? localTime(new Date(s.out), s.tz) : 'still open'}${s.out ? `, ${hours(minutesOf(s))}` : ''}. The old time is kept with your reason`,
        ...(r.reopened ? [`the week of ${r.reopened} goes back for approval`] : []),
      ], code: 0 };
    }
    if (sub === 'pending') {
      const list = withRecords(root, TIME, (st) => pendingFor(st, root, me), records);
      if (json) return { lines: [JSON.stringify(list, null, 2)], code: 0 };
      if (!list.length) return { lines: ['no timesheets are waiting for your approval'], code: 0 };
      return { lines: [`${list.length} timesheet${list.length === 1 ? '' : 's'} waiting for your approval:`, ...list.map((w) => `  ${w.employee}, week of ${w.week}: ${hours(w.minutes)}  (onecrew timesheet approve ${w.employee} --week ${w.week} --as ${me})`)], code: 0 };
    }
    if (sub === 'status') {
      const s = withRecords(root, TIME, (st) => openSession(st, me), records);
      return { lines: [s ? `clocked in since ${localTime(new Date(s.in), s.tz)} on ${localDate(new Date(s.in), s.tz)} (session ${s.id})` : 'not clocked in'], code: 0 };
    }
    return fail(`'${sub}' is not a timesheet command.\n${TIME_HELP}`);
  } catch (e) { return fail((e as Error).message); }
}
