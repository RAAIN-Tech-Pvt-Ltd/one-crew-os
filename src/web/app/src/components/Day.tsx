// The person's own working day: the clock button in the top bar and the card on the Inbox. Both read the same day, and one
// that changes it tells the other.
import { useEffect, useState } from 'react';
import { CalendarDays, Clock, LogOut as ClockOut, Send } from 'lucide-react';
import { openFor, span, type Day, type DayAnswer } from '../../../../core/company/day-view.ts';
import { act, can, useApi } from '../api.ts';
import { perform } from './app.tsx';
import { Button } from './ui/button.tsx';
import { Card } from './ui/card.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog.tsx';
import { Field, Input } from './ui/input.tsx';
import { Tooltip } from './ui/misc.tsx';

const CHANGED = 'onecrew-day';
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

function useDay(): DayAnswer | undefined {
  const data = useApi<DayAnswer | Record<string, never>>(can('my-time') ? `my-day?tz=${encodeURIComponent(zone)}` : null), [, tick] = useState(0);
  useEffect(() => {
    window.addEventListener(CHANGED, data.reload);
    const timer = setInterval(() => tick((n) => n + 1), 30_000);
    return () => { window.removeEventListener(CHANGED, data.reload); clearInterval(timer); };
  }, [data.reload]);
  const d = data.data;
  return d && ('day' in d || 'problem' in d) ? (d as DayAnswer) : undefined;
}

const changed = () => window.dispatchEvent(new Event(CHANGED));
const run = (verb: string, args: string[] = []) => perform(() => act('my-time', { verb, args, tz: zone }), changed);

function ClockAction({ day, inBar }: { day: Day; inBar?: boolean }) {
  const [busy, setBusy] = useState(false), out = Boolean(day.since), label = out ? 'Clock out' : 'Clock in', Icon = out ? ClockOut : Clock;
  const go = async () => { setBusy(true); await run(out ? 'clockout' : 'clockin'); setBusy(false); };
  return (
    <Button size="sm" variant={out || inBar ? 'outline' : 'default'} disabled={busy} onClick={() => void go()} aria-label={out ? `${label}, clocked in for ${span(openFor(day))}` : label}>
      <Icon /><span className={inBar ? 'max-md:hidden' : undefined}>{label}</span>{out && inBar ? <span className="tabular-nums text-success">{span(openFor(day))}</span> : null}
    </Button>
  );
}

/** In the top bar of every page, for somebody who works for a company here. */
export function ClockButton() {
  const d = useDay();
  if (!d || !('day' in d)) return null;
  return <Tooltip label={d.day.since ? 'End your working day' : 'Start your working day'}><span className="shrink-0"><ClockAction day={d.day} inBar /></span></Tooltip>;
}

function LeaveDialog({ onClose }: { onClose: () => void }) {
  const [from, setFrom] = useState(''), [to, setTo] = useState(''), [kind, setKind] = useState('annual'), [reason, setReason] = useState(''), [busy, setBusy] = useState(false);
  const ask = async () => {
    setBusy(true);
    if (await run('hr', ['leave', 'request', '--from', from, '--to', to || from, ...(kind.trim() ? ['--kind', kind.trim()] : []), ...(reason.trim() ? ['--reason', reason.trim()] : [])])) onClose();
    setBusy(false);
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Ask for leave</DialogTitle><DialogDescription>Your manager, or a lead, answers it.</DialogDescription></DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First day" htmlFor="leave-from"><Input id="leave-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Last day" htmlFor="leave-to"><Input id="leave-to" type="date" min={from} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="Kind" htmlFor="leave-kind"><Input id="leave-kind" value={kind} onChange={(e) => setKind(e.target.value)} /></Field>
          <Field label="Reason (optional)" htmlFor="leave-reason"><Input id="leave-reason" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={!from || busy} onClick={() => void ask()}>{busy ? 'Working' : 'Ask for leave'}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function HoursDialog({ onClose }: { onClose: () => void }) {
  const [lines, setLines] = useState<string[]>();
  useEffect(() => { act('my-time', { verb: 'timesheet', args: [], tz: zone }).then((r) => setLines((r as { lines?: string[] } | undefined)?.lines ?? []), (e: Error) => setLines([e.message])); }, []);
  return <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}><DialogContent><DialogHeader><DialogTitle>Your hours this week</DialogTitle><DialogDescription>Each time you clocked in and out.</DialogDescription></DialogHeader>
    <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg border bg-muted/40 p-3 text-sm">{lines ? lines.join('\n') : 'Loading'}</pre></DialogContent></Dialog>;
}

/** On the Inbox: where the day stands, and what is done most days. */
export function DayCard() {
  const d = useDay(), [open, setOpen] = useState<'leave' | 'hours'>();
  if (!d) return null;
  if (!('day' in d)) return <Card className="mb-4 px-4 py-3 text-sm text-muted-foreground">{d.problem}</Card>;
  const day = d.day, leave = day.leave[0];
  return (
    <Card className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" role="region" aria-label="Your day">
      <div className="min-w-0 flex-1 basis-56 text-sm"><p className="font-medium">{day.since ? `Clocked in for ${span(openFor(day))}` : 'Not clocked in'}</p>
        <p className="text-muted-foreground">{span(day.minutes + openFor(day))} this week{day.status === 'open' ? '' : `, ${day.status}`}{day.rejected.length ? ` · ${day.rejected.length} sent back` : ''}{leave ? ` · ${leave.kind} leave ${leave.from} to ${leave.to}, ${leave.status}` : ''}</p></div>
      <div className="flex flex-wrap gap-2"><ClockAction day={day} />
        <Button size="sm" variant="outline" onClick={() => setOpen('hours')}><Clock />Your hours</Button>
        {!day.since && day.minutes > 0 && (day.status === 'open' || day.status === 'rejected') ? <Button size="sm" variant="outline" onClick={() => void run('timesheet', ['submit'])}><Send />Send the week</Button> : null}
        <Button size="sm" variant="outline" onClick={() => setOpen('leave')}><CalendarDays />Ask for leave</Button></div>
      {open === 'leave' ? <LeaveDialog onClose={() => setOpen(undefined)} /> : open === 'hours' ? <HoursDialog onClose={() => setOpen(undefined)} /> : null}
    </Card>
  );
}
