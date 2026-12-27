/**
 * A person's own day for the web: read at /api/my-day, changed by the same commands the terminal has. On a company
 * server the sign-in says who it is; on a computer the core decides, which asks the company server when signed in to one.
 */
import { DAY_VERBS, dayOf, myDay, runDay, runHere, type DayIo, type DayVerb, type Ran } from '../core/company/day.ts';
import type { Resolved } from '../core/company/people.ts';
import type { GitHubApi } from '../core/roles/github.ts';
import type { WebAction } from './server.ts';

const MOST = 20, LONG = 600;
/** How old a clock entry may be when a computer that was offline sends it. */
const LATE_MS = 7 * 86_400_000;

/** The browser's or computer's own time zone, so that a day and a week are the person's and not the server's. */
function zone(v: unknown): { tz?: string } {
  if (typeof v !== 'string' || !v) return {};
  try { new Intl.DateTimeFormat('en', { timeZone: v }); return { tz: v }; } catch { throw new Error('that is not a time zone'); }
}

export function dayApi(o: { root: string; home: string; person?: { p: Resolved; api: GitHubApi }; io?: DayIo }): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  const base: DayIo = { home: o.home, ...o.io };
  return {
    endpoints: {
      'my-day': async (q) => {
        const io = { ...base, ...zone(q.get('tz')) };
        return (o.person ? dayOf(o.root, o.person.p, io) : await myDay(o.root, io)) ?? {};
      },
    },
    actions: {
      'my-time': { run: async (b): Promise<Ran & { said: string }> => {
        const verb = b.verb as DayVerb, args = b.args ?? [];
        if (!DAY_VERBS.includes(verb)) throw new Error(`choose one of: ${DAY_VERBS.join(', ')}`);
        if (!Array.isArray(args) || args.length > MOST || args.some((a) => typeof a !== 'string' || a.length > LONG)) throw new Error('args is a short list of words');
        // Who it is comes from the sign-in and nothing else.
        if (args.some((a: string) => a === '--as' || a.startsWith('--as='))) throw new Error('leave out --as: your sign-in says who you are');
        const io: DayIo = { ...base, ...zone(b.tz) };
        let later = false;
        if (o.person && b.at !== undefined) {
          const at = typeof b.at === 'string' ? Date.parse(b.at) : NaN, now = (io.now ?? new Date()).getTime();
          if (verb !== 'clockin' && verb !== 'clockout') throw new Error('only clocking in and out is sent later');
          if (Number.isNaN(at) || at > now + 60_000 || now - at > LATE_MS) throw new Error('that time is not within the last 7 days; ask for a correction instead: onecrew timesheet correct');
          io.now = new Date(at); later = true;
        }
        const r = o.person ? runHere(verb, args as string[], o.root, { ...io, api: o.person.api, clock: later ? "their computer's clock, sent later" : "the company server's clock" }) : await runDay(verb, args as string[], o.root, io);
        if (r.code) throw new Error(r.lines.join('\n').replace(/^refused: /, ''));
        // The commands it names need no --as from somebody who is signed in.
        const lines = o.person ? r.lines.map((l) => l.replaceAll(` --as ${o.person!.p.employee.id}`, '')) : r.lines;
        return { lines, code: 0, said: lines[0] ?? 'Done' };
      } },
    },
  };
}
