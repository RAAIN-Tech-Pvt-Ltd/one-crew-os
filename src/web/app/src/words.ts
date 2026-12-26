// What the engine keeps in its own short form, as a person would say it.

export { roleName } from '../../../core/roles/names.ts';

const DAYS: Record<string, string> = { mon: 'Mondays', tue: 'Tuesdays', wed: 'Wednesdays', thu: 'Thursdays', fri: 'Fridays', sat: 'Saturdays', sun: 'Sundays' };
const nth = (n: number): string => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
/** When a job runs: `weekly mon 09:00` is Mondays at 09:00. */
export function cadence(c: string): string {
  const [kind = '', a = '', b = ''] = c.split(' '), every = /^(\d+)(m|h)$/.exec(a);
  if (kind === 'hourly') return 'Every hour';
  if (kind === 'every' && every) return `Every ${every[1]} ${every[2] === 'm' ? 'minutes' : 'hours'}`;
  if (kind === 'daily') return `Every day at ${a}`;
  if (kind === 'weekdays') return `Weekdays at ${a}`;
  if (kind === 'weekly' && DAYS[a]) return `${DAYS[a]} at ${b}`;
  if (kind === 'monthly') return `On the ${nth(Number(a))} of each month at ${b}`;
  if (kind === 'once') return `Once, on ${a} at ${b}`;
  return c;
}

const EVENTS: Record<string, string> = { 'ci-failed': 'when a pipeline fails', 'release-published': 'when a release is published', 'issue-labelled': 'when an issue is labelled' };
export const onEvent = (event: string): string => EVENTS[event] ?? `on ${event.replace(/-/g, ' ')}`;

const STARTED: Record<string, string> = { manual: 'A person', schedule: 'Its schedule', run: 'A test run', pull: 'A pull request', fix: 'A fix' };
export const startedBy = (t: string): string => STARTED[t] ?? (EVENTS[t] ? EVENTS[t]!.replace('when a', 'A') : t);

export const sentence = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1);
/** A moment to come, on the clock of whoever reads it. */
export const onDay = (t: number): string => new Date(t).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
