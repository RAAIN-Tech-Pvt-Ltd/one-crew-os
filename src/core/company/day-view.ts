/** What a person's working day is and how it is said: shared by the terminal and the web, so it imports nothing. */

export interface Day {
  who: string;
  /** When the open session began; not there while clocked out. */
  since?: string;
  week: string; minutes: number; status: 'open' | 'submitted' | 'approved' | 'rejected';
  /** Weeks that came back and have to be sent again. */
  rejected: string[];
  leave: { from: string; to: string; kind: string; status: string }[];
  /** Timesheets and leave of other people that wait for this person. */
  waiting: number;
  /** Clock entries kept on this computer until the company server answers. */
  unsent?: number;
}
/** The day, or why it cannot be read. */
export type DayAnswer = { day: Day } | { problem: string };

export const span = (minutes: number): string => `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
/** Minutes since the open session began. */
export const openFor = (d: Day, now = Date.now()): number => (d.since ? Math.max(0, Math.floor((now - Date.parse(d.since)) / 60_000)) : 0);

/** The day in one line: `clocked in for 2h 05m · 12h 30m this week`. */
export function dayLine(d: Day, now = Date.now()): string {
  const leave = d.leave[0];
  return [
    d.since ? `clocked in for ${span(openFor(d, now))}` : 'not clocked in', `${span(d.minutes + openFor(d, now))} this week${d.status === 'open' ? '' : `, ${d.status}`}`,
    ...(d.rejected.length ? [`${d.rejected.length} week${d.rejected.length === 1 ? '' : 's'} sent back`] : []),
    ...(leave ? [`${leave.kind} leave ${leave.from} to ${leave.to}, ${leave.status}`] : []),
    ...(d.waiting ? [`${d.waiting} waiting for your answer`] : []),
    ...(d.unsent ? ['kept here until the server answers'] : []),
  ].join('   ·   ');
}

/** What somebody who works here does most days: the command as typed, and what it does. One with a `<` is finished by the person. */
export function dayCommands(d: Day): [command: string, what: string][] {
  return [
    d.since ? ['clockout', 'end your working day'] : ['clockin', 'start your working day; --project <name> says on what'],
    ['timesheet', 'your hours this week'],
    ...(!d.since && d.minutes > 0 && (d.status === 'open' || d.status === 'rejected') ? [['timesheet submit', 'send this week for approval'] as [string, string]] : []),
    ['hr leave request --from <date> --to <date>', 'ask for leave'],
    ...(d.waiting ? [['me', 'what waits for your answer, and what you can reach'] as [string, string]] : []),
  ];
}
