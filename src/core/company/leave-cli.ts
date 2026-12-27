/** `onecrew hr leave`: asking for, deciding and listing leave, for the terminal, the browser terminal and agents. */
import { proveActor } from './signin-rule.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import { mayApprove, waitsFor } from './approvers.ts';
import { cancelLeave, decideLeave, leavePendingFor, requestLeave, requestsOf, type LeaveRequest } from './leave.ts';
import { verified } from './people.ts';
import { withRecords } from './records.ts';
import type { Storage } from '../storage/index.ts';
import { localDate } from './time.ts';

export const HR_HELP = `onecrew hr leave request --from YYYY-MM-DD --to YYYY-MM-DD [--kind <word>] [--reason "..."]
onecrew hr leave list [--for <id>] [--json]     your requests, or someone's you may approve
onecrew hr leave pending                         requests waiting for your decision
onecrew hr leave approve <request>
onecrew hr leave reject <request> --reason "..."
onecrew hr leave cancel <request>                your own, before approved leave starts

Without --as it is whoever is signed in: on the company server this computer is connected to, else on GitHub.
--as <id> names an active employee in the registry by hand. Leave is approved by the person's manager, or by a company owner, or
by a department lead of their department (.onecrew/company/authority.json can change who), never by the person. Days
are whole calendar days, both ends included; the count of Monday-to-Friday days is shown beside them. Requests are
kept where the storage plan keeps leave (SQLite under the onecrew data folder by default), never in the repository.`;

export interface Io { home?: string; env?: NodeJS.ProcessEnv; now?: Date; tz?: string; api?: GitHubApi }

type Result = { lines: string[]; code: number };
const fail = (text: string): Result => ({ lines: [text], code: 1 });
const VALUED = new Set(['--as', '--for', '--from', '--to', '--kind', '--reason']);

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

const days = (r: LeaveRequest) => `${r.days} day${r.days === 1 ? '' : 's'}${r.workdays !== r.days ? `, ${r.workdays} on weekdays` : ''}`;
function line(r: LeaveRequest, withWho: boolean): string {
  const last = r.history[r.history.length - 1]!;
  const decided = r.status === 'requested' ? '' : ` by ${last.by}${last.reason ? `: ${last.reason}` : ''}`;
  return `  ${withWho ? `${r.employee}  ` : ''}${r.from} to ${r.to}  ${r.kind}, ${days(r)}  ${r.status}${decided}  (${r.id})`;
}

/** Runs `hr leave ...`. Exit 1 on a refusal; nothing is changed when one is printed. */
export function hrCommand(args: string[], root: string, io: Io = {}): Result {
  if (args.includes('--help') || args.includes('-h') || !args.length) return { lines: [HR_HELP], code: args.length ? 0 : 1 };
  const { flags, words, json, missing } = parse(args);
  const [area, sub, target] = words;
  if (area !== 'leave') return fail(`'hr ${area ?? ''}' is not a command; hr has leave only.\n${HR_HELP}`);
  if (missing) return fail(`${missing} needs a value. ${HR_HELP.split('\n').find((l) => l.includes(missing)) ?? ''}`.trim());
  if (!flags['--as']) return fail('hr leave needs --as <your id>, an active employee in the registry, because leave belongs to a person');
  const now = io.now ?? new Date();
  const tz = io.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
  const records = { home: io.home, env: io.env };
  try {
    const me = verified(root, proveActor(root, flags['--as'], io.api ?? ghApi))!.employee.id;
    const run = <T>(fn: (s: Storage) => T): T => withRecords(root, 'leave', fn, records);
    if (!sub || sub === 'list') {
      const who = flags['--for'] ?? me;
      if (who !== me) mayApprove(root, me, who, 'leave');
      const list = run((st) => requestsOf(st, who));
      if (json) return { lines: [JSON.stringify(list, null, 2)], code: 0 };
      if (!list.length) return { lines: [`${who} has no leave requests`], code: 0 };
      return { lines: [`${who}'s leave:`, ...list.map((r) => line(r, false))], code: 0 };
    }
    if (sub === 'request') {
      if (!flags['--from'] || !flags['--to']) return fail(`hr leave request needs --from and --to, e.g. onecrew hr leave request --from 2026-12-24 --to 2026-12-26 --kind annual --as ${me}`);
      const r = run((st) => requestLeave(st, me, { from: flags['--from']!, to: flags['--to']!, kind: flags['--kind'], reason: flags['--reason'] }, now));
      return { lines: [`asked for ${r.kind} from ${r.from} to ${r.to} (${days(r)}). ${waitsFor(root, r.employee, 'leave')}. Request ${r.id}`], code: 0 };
    }
    if (sub === 'approve' || sub === 'reject') {
      if (!target) return fail(`hr leave ${sub} needs a request id; onecrew hr leave pending --as ${me} lists them`);
      const r = run((st) => decideLeave(st, root, me, target, sub === 'approve' ? 'approved' : 'rejected', now, flags['--reason']));
      return { lines: [`${r.request.status} ${r.request.employee}'s ${r.request.kind} from ${r.request.from} to ${r.request.to} (${days(r.request)}), because ${r.because}`], code: 0 };
    }
    if (sub === 'cancel') {
      if (!target) return fail(`hr leave cancel needs a request id; onecrew hr leave list --as ${me} lists yours`);
      const r = run((st) => cancelLeave(st, me, target, now, localDate(now, tz)));
      return { lines: [`cancelled your ${r.kind} from ${r.from} to ${r.to}`], code: 0 };
    }
    if (sub === 'pending') {
      const list = run((st) => leavePendingFor(st, root, me));
      if (json) return { lines: [JSON.stringify(list, null, 2)], code: 0 };
      if (!list.length) return { lines: ['no leave is waiting for your decision'], code: 0 };
      return { lines: [`${list.length} leave request${list.length === 1 ? '' : 's'} waiting for your decision:`, ...list.map((r) => line(r, true)), `decide one with: onecrew hr leave approve <request> --as ${me}`], code: 0 };
    }
    return fail(`'${sub}' is not a leave command.\n${HR_HELP}`);
  } catch (e) { return fail((e as Error).message); }
}
