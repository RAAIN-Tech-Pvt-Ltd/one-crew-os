// When something runs, chosen in plain words. What is saved is the short form the schedule reads, such as `weekly mon 09:00`.
import { cadence } from '../words.ts';
import { Field, Input, NativeSelect } from './ui/input.tsx';

const DAYS = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']] as const;
const EVERY = [['15m', '15 minutes'], ['30m', '30 minutes'], ['1h', 'hour'], ['2h', '2 hours'], ['3h', '3 hours'], ['4h', '4 hours'], ['6h', '6 hours'], ['12h', '12 hours']] as const;
const KINDS = [['weekdays', 'Weekdays (Monday to Friday)'], ['daily', 'Every day'], ['weekly', 'Once a week'], ['monthly', 'Once a month'], ['every', 'Every few minutes or hours']] as const;
/** Today, as a date field writes it. */
const today = (): string => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
interface Parts { kind: string; day: string; date: string; time: string; every: string; on: string }

export function partsOf(at: string): Parts {
  const [kind = '', a = '', b = ''] = at.split(' '), usual = { day: 'mon', date: '1', time: '09:00', every: '6h', on: today() };
  if (kind === 'hourly') return { ...usual, kind: 'every', every: '1h' };
  if (kind === 'every') return { ...usual, kind, every: a };
  if (kind === 'weekly') return { ...usual, kind, day: a, time: b };
  if (kind === 'once') return { ...usual, kind, on: a, time: b };
  if (kind === 'monthly') return { ...usual, kind, date: a, time: b };
  if (kind === 'daily' || kind === 'weekdays') return { ...usual, kind, time: a };
  return { ...usual, kind: at === 'manual' ? 'manual' : 'weekdays' };
}
export const atOf = (p: Parts): string => p.kind === 'every' ? `every ${p.every}` : p.kind === 'weekly' ? `weekly ${p.day} ${p.time}` : p.kind === 'monthly' ? `monthly ${p.date} ${p.time}` : p.kind === 'once' ? `once ${p.on} ${p.time}` : p.kind === 'manual' ? 'manual' : `${p.kind} ${p.time}`;
export const whenWords = (at: string): string => (at === 'manual' || at === 'on demand' ? 'Only when somebody asks' : cadence(at));

export function When({ id, label, value, onChange, manual, once, zone, hint }: { id: string; label: string; value: string; onChange: (at: string) => void; /** It may also be left to run only when somebody asks. */ manual?: boolean; /** It may also run a single time. */ once?: boolean; zone?: string; hint?: string }) {
  const p = partsOf(value), set = (change: Partial<Parts>) => onChange(atOf({ ...p, ...change })), every = EVERY.some(([v]) => v === p.every) ? EVERY : [...EVERY, [p.every, p.every] as const];
  return <fieldset className="grid gap-3">
    <legend className="mb-2 text-sm font-medium">{label}</legend>
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="How often" htmlFor={`${id}-kind`}><NativeSelect id={`${id}-kind`} value={p.kind} onChange={(e) => set({ kind: e.target.value })}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}{manual ? <option value="manual">Only when somebody asks</option> : null}{once || p.kind === 'once' ? <option value="once">Once, on a day</option> : null}</NativeSelect></Field>
      {p.kind === 'every' ? <Field label="Every" htmlFor={`${id}-every`}><NativeSelect id={`${id}-every`} value={p.every} onChange={(e) => set({ every: e.target.value })}>{every.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</NativeSelect></Field> : null}
      {p.kind === 'weekly' ? <Field label="Day" htmlFor={`${id}-day`}><NativeSelect id={`${id}-day`} value={p.day} onChange={(e) => set({ day: e.target.value })}>{DAYS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</NativeSelect></Field> : null}
      {p.kind === 'once' ? <Field label="Date" htmlFor={`${id}-on`}><Input id={`${id}-on`} type="date" required value={p.on} onChange={(e) => { if (e.target.value) set({ on: e.target.value }); }} /></Field> : null}
      {p.kind === 'monthly' ? <Field label="Day of the month" htmlFor={`${id}-date`}><NativeSelect id={`${id}-date`} value={p.date} onChange={(e) => set({ date: e.target.value })}>{Array.from({ length: 28 }, (_, i) => String(i + 1)).map((n) => <option key={n} value={n}>{n}</option>)}</NativeSelect></Field> : null}
      {['every', 'manual'].includes(p.kind) ? null : <Field label="Time" htmlFor={`${id}-time`}><Input id={`${id}-time`} type="time" required value={p.time} onChange={(e) => { if (e.target.value) set({ time: e.target.value }); }} /></Field>}
    </div>
    <p className="text-xs text-muted-foreground" aria-live="polite">{whenWords(atOf(p))}{zone && !['every', 'manual'].includes(p.kind) ? `, ${zone} time` : ''}.{hint ? ` ${hint}` : ''}</p>
  </fieldset>;
}
