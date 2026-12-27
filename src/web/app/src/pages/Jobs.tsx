// What works by itself: the jobs on a schedule, and every run of a coding agent with what it did.
import { JobBook } from '../components/JobBook.tsx';
import { Unticked } from '../components/Unticked.tsx';
import { useState } from 'react';
import { Activity, CalendarClock, CircleCheck, CircleX } from 'lucide-react';
import { useApi, when } from '../api.ts';
import { Badge, type Tone } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { EmptyState, Loader, Notice, PageHeader } from '../components/app.tsx';
import { Listed } from '../components/list.tsx';
import { navigate, setQuery, useLocation } from '../router.ts';

export function JobsPage() {
  const data = useApi<{ repository: boolean; ticking: boolean }>('schedule'), d = data.data;
  return (
    <>
      <PageHeader icon={CalendarClock} title="Scheduled jobs" description="What runs for you by itself. Start from a ready-made job or write your own, and change it whenever you like." />
      <JobBook top={!d ? null : !d.repository ? <Notice tone="info">Jobs belong to a repository, and this folder is not one. Open OneCrew OS in a repository to add one.</Notice> : !d.ticking ? <Unticked onDone={data.reload} /> : null} />
    </>
  );
}

const took = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

interface Run { id: string; job?: string; provider: string; account: string; model?: string; request: string; state: string; activity: string; startedAt: number; endedAt?: number; toolCalls: number; costUsd?: number; modified: string[]; commands: string[]; verification?: { state?: string } | string }
interface Event { id: string; type: string; at: number; data: Record<string, unknown> }
const GROUPS = [['', 'All'], ['active', 'Working'], ['approval', 'Needs you'], ['blocked', 'Stopped'], ['completed', 'Done'], ['failed', 'Failed']] as const;
const RUN: Record<string, { text: string; tone: Tone }> = { WAITING_FOR_APPROVAL: { text: 'Needs you', tone: 'warning' }, BLOCKED: { text: 'Stopped', tone: 'warning' }, COMPLETED: { text: 'Done', tone: 'success' }, FAILED: { text: 'Failed', tone: 'destructive' }, CANCELLED: { text: 'Cancelled', tone: 'secondary' } };
const runState = (s: string) => RUN[s] ?? { text: 'Working', tone: 'info' as const };
const told = (e: Event): string => { const d = e.data, v = [d.tool, d.command, d.path, d.text, d.activity, d.message, d.reason].filter((x): x is string => typeof x === 'string' && x !== ''); return v.join(' · ').slice(0, 400); };

function OneRun({ id }: { id: string }) {
  const data = useApi<{ run: Run; events: Event[] }>(`runs?id=${encodeURIComponent(id)}`);
  return <Loader loaded={data}>{({ run: r, events }) => (
    <div className="grid gap-6">
      <Card className="grid gap-3 p-5"><div className="flex flex-wrap items-center gap-3"><Badge variant={runState(r.state).tone}>{runState(r.state).text}</Badge><span className="text-sm text-muted-foreground">{r.provider}, {r.account}{r.model ? `, ${r.model}` : ''} · {when(r.startedAt)}{r.endedAt ? `, ${took(r.endedAt - r.startedAt)}` : ''}{r.costUsd === undefined ? '' : ` · $${r.costUsd.toFixed(2)}`}</span></div>
        <p className="whitespace-pre-wrap break-words">{r.request}</p>
        {r.modified.length ? <details open><summary className="cursor-pointer text-sm font-medium">{r.modified.length} {r.modified.length === 1 ? 'file' : 'files'} changed</summary><ul className="mt-2 grid gap-1 font-mono text-xs text-muted-foreground">{r.modified.map((f) => <li key={f} className="break-all">{f}</li>)}</ul></details> : null}
        {r.commands.length ? <details><summary className="cursor-pointer text-sm font-medium">{r.commands.length} {r.commands.length === 1 ? 'command' : 'commands'}</summary><ul className="mt-2 grid gap-1 font-mono text-xs text-muted-foreground">{r.commands.map((c, i) => <li key={i} className="break-all">{c}</li>)}</ul></details> : null}</Card>
      <Card className="overflow-hidden"><CardHeader><CardTitle>Step by step</CardTitle></CardHeader><Listed items={events} text={(e) => `${e.type} ${told(e)}`} label="steps" size={50}>{(shown) => <ol className="divide-y border-t text-sm">{shown.map((e) => <li key={e.id} className="flex flex-wrap gap-x-3 px-5 py-2"><span className="w-40 shrink-0 text-muted-foreground">{e.type.toLowerCase().replaceAll(/[_.]/g, ' ')}</span><span className="min-w-0 flex-1 break-words">{told(e)}</span></li>)}</ol>}</Listed></Card>
    </div>)}</Loader>;
}

export function AgentRunsPage() {
  const { query } = useLocation(), id = query.get('id'), [group, setGroup] = useState('');
  const data = useApi<{ summary: Record<string, number>; runs: Run[] }>(id ? null : `runs${group ? `?state=${group}` : ''}`);
  return (
    <>
      <PageHeader icon={Activity} title="Runs" description="Every task a coding agent worked on: what was asked, what it changed and how it ended." {...(id ? { actions: <Button variant="outline" onClick={() => setQuery('id', '')}>All runs</Button> } : {})} />
      {id ? <OneRun id={id} /> : <Loader loaded={data}>{(d) => <>
        <div role="group" aria-label="Show" className="mb-4 flex flex-wrap gap-2">{GROUPS.map(([v, l]) => <Button key={v} size="sm" variant={group === v ? 'secondary' : 'ghost'} aria-pressed={group === v} onClick={() => setGroup(v)}>{l}{v ? ` ${d.summary[v] ?? 0}` : ''}</Button>)}</div>
        <Card className="overflow-hidden">{d.runs.length ? <Listed items={d.runs} text={(r) => `${r.request} ${r.provider} ${r.account} ${r.activity} ${r.job ?? ''}`} label="runs" filter={{ label: 'Agent', of: (r) => r.provider }}>{(shown) => <ul aria-label="Runs" className="divide-y">{shown.map((r) => (
          <li key={r.id}><button type="button" onClick={() => setQuery('id', r.id)} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-left hover:bg-accent/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
            {r.state === 'COMPLETED' ? <CircleCheck className="size-5 text-success" aria-hidden /> : r.state === 'FAILED' ? <CircleX className="size-5 text-destructive" aria-hidden /> : <Activity className="size-5 text-muted-foreground" aria-hidden />}
            <span className="min-w-0 flex-1"><span className="line-clamp-2 break-words font-medium">{r.request}</span><span className="block text-xs text-muted-foreground">{r.provider}, {r.account}{r.job ? `, job ${r.job}` : ''} · {when(r.startedAt)}{r.modified.length ? ` · ${r.modified.length} files changed` : ''}</span></span>
            <Badge variant={runState(r.state).tone}>{runState(r.state).text}</Badge></button></li>))}</ul>}</Listed>
          : <EmptyState icon={Activity} title={group ? 'No run is in this state' : 'No agent has run yet'} action={group ? null : <Button onClick={() => navigate('/agents')}>Start a session</Button>}>Each task you give a coding agent is listed here with what it did.</EmptyState>}</Card>
      </>}</Loader>}
    </>
  );
}
