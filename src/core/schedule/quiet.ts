/**
 * Quiet hours: the hours a person works by hand and wants their agent limits left alone. A job with quiet hours does
 * not start, retry or continue after a limit reset inside them; it waits for them to end. Local time, like the schedule.
 * Written "09:00-17:00" for every day, or "weekdays 09:00-17:00"; a window that ends before it starts crosses midnight.
 */
export interface Quiet { weekdaysOnly: boolean; from: number; to: number }

const WINDOW = /^(?:(weekdays)\s+)?([01]?\d|2[0-3]):([0-5]\d)\s*-\s*([01]?\d|2[0-3]):([0-5]\d)$/i;

export function parseQuiet(spec: string): Quiet {
  const m = WINDOW.exec(spec.trim());
  if (!m) throw new Error(`'${spec}': write quiet hours as 09:00-17:00 or weekdays 09:00-17:00`);
  const from = Number(m[2]) * 60 + Number(m[3]);
  const to = Number(m[4]) * 60 + Number(m[5]);
  if (from === to) throw new Error(`'${spec}': the window starts and ends at the same time`);
  return { weekdaysOnly: Boolean(m[1]), from, to };
}

const minutesOf = (d: Date): number => d.getHours() * 60 + d.getMinutes();
const weekday = (d: Date): boolean => d.getDay() >= 1 && d.getDay() <= 5;

/** Whether `now` is inside the window. After midnight, a window that crossed it still belongs to the day it began. */
export function inQuiet(spec: string, now: Date): boolean {
  const q = parseQuiet(spec);
  const t = minutesOf(now);
  if (q.from < q.to) return t >= q.from && t < q.to && (!q.weekdaysOnly || weekday(now));
  if (t >= q.from) return !q.weekdaysOnly || weekday(now);
  if (t < q.to) { const began = new Date(now.getTime() - 24 * 3_600_000); return !q.weekdaysOnly || weekday(began); }
  return false;
}

/** When the window that holds `now` ends, for the message; undefined when `now` is outside it. */
export function quietEnds(spec: string, now: Date): Date | undefined {
  if (!inQuiet(spec, now)) return undefined;
  const q = parseQuiet(spec);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.floor(q.to / 60), q.to % 60);
  if (end <= now) end.setDate(end.getDate() + 1);
  return end;
}

export const clockText = (d: Date): string => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
