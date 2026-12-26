// What works by itself: the jobs on a schedule, and every run of a coding agent with what it did.
import { useEffect, useState } from 'react';
import { Activity, CalendarClock, CircleCheck, CircleX, Clock, Pause, Play, Plus, Trash2 } from 'lucide-react';
import { act, useApi, when } from '../api.ts';
import { Badge, type Tone } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { EmptyState, Loader, Notice, PageHeader, perform } from '../components/app.tsx';
import { FormAction, type Values } from '../components/forms.tsx';
import { agentFields, placeFields, ResultPlaces, type AgentAccount, type Models, type MySettings } from '../components/choices.tsx';
import { PageTabs } from '../components/PageTabs.tsx';
import { Listed } from '../components/list.tsx';
import { navigate, setQuery, useLocation } from '../router.ts';

interface Job { id: string; kind: string; what: string; where: string; delivers: string; state: string; status: string; next: string; paused: boolean }
interface JobRun { job: string; at: number; ms: number; outcome: string; said: string[] }
interface Data { repository: boolean; ticking: boolean; jobs: Job[]; runs: JobRun[]; checks: { value: string; label: string }[]; modes: { value: string; label: string }[]; accounts?: AgentAccount[]; models?: Models }

const JOB: Record<string, { text: string; tone: Tone }> = {
  running: { text: 'Running', tone: 'info' }, waiting: { text: 'Waiting for a limit', tone: 'warning' }, held: { text: 'Held', tone: 'warning' }, ok: { text: 'Ended well', tone: 'success' }, failed: { text: 'Failed', tone: 'destructive' }, paused: { text: 'Paused', tone: 'secondary' },
};
const jobState = (s: string) => JOB[s] ?? { text: 'Not run yet', tone: 'secondary' as const };
const ENDED: Record<string, { text: string; tone: Tone }> = { passed: { text: 'Nothing to do', tone: 'success' }, found: { text: 'Did something', tone: 'info' }, failed: { text: 'Failed', tone: 'destructive' }, timeout: { text: 'Took too long', tone: 'destructive' }, waiting: { text: 'Waiting', tone: 'warning' } };
const took = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

function AddJob({ d, s, onDone, variant = 'default' }: { s: MySettings | undefined; d: Data; onDone: () => void; variant?: 'default' | 'outline' }) {
  return <FormAction action="schedule-add" extra={{ results: true }} label="Add a job" icon={Plus} variant={variant} title="Add a scheduled job" submit="Add it" onDone={onDone} fields={[
    { name: 'kind', label: 'What it does', kind: 'select', options: [{ value: 'agent', label: 'A coding agent does a task' }, { value: 'check', label: 'A check runs' }, { value: 'pulls', label: 'Open pull requests are tested' }] },
    { name: 'prompt', label: 'The task', kind: 'area', required: true, placeholder: 'Update the outdated dependencies that have a security notice', when: (v) => v.kind === 'agent' },
    ...agentFields({ accounts: d.accounts ?? [], models: d.models, any: 'Whichever has room', sizes: true }).map((f) => ({ ...f, when: (v: Values) => v.kind === 'agent' && (!f.when || f.when(v)) })),
    { name: 'mode', label: 'How far it goes', kind: 'select', options: d.modes, when: (v) => v.kind === 'agent' },
    { name: 'budget', label: 'The most it may spend, in US dollars', value: '2', required: true, hint: '0 is no limit', when: (v) => v.kind === 'agent' },
    { name: 'check', label: 'Which check', kind: 'select', options: d.checks, when: (v) => v.kind === 'check' },
    { name: 'at', label: 'When', kind: 'select', options: [{ value: 'daily 02:00', label: 'Every night at 02:00' }, { value: 'weekdays 07:00', label: 'Weekdays at 07:00' }, { value: 'weekly mon 07:00', label: 'Mondays at 07:00' }, { value: 'hourly', label: 'Every hour' }, { value: 'every 15m', label: 'Every 15 minutes' }] },
    { name: 'id', label: 'Name', required: true, placeholder: 'nightly-audit', hint: 'Lowercase letters, digits and dashes' },
    ...placeFields(s).map((f) => ({ ...f, when: (v: Values) => v.kind === 'agent' })),
  ]} />;
}

export function JobsPage() {
  const settings = useApi<MySettings>('my-settings'), s = settings.data;
  const data = useApi<Data>('schedule'), { reload } = data, busy = data.data?.jobs.some((j) => j.state === 'running') === true;
  useEffect(() => { if (!busy) return; const t = setInterval(reload, 5000); return () => clearInterval(t); }, [busy, reload]);
  return (
    <>
      <PageHeader icon={CalendarClock} title="Scheduled jobs" description="What runs by itself: a coding agent's task, a check, or the tests of your pull requests." {...(data.data?.jobs.length ? { actions: <AddJob d={data.data} s={s} onDone={reload} /> } : {})} />
      <Loader loaded={data}>{(d) => (
        <div className="grid gap-6">
          {!d.ticking ? <Notice><span className="mb-2 block">This computer does not run scheduled jobs yet, so nothing starts by itself.</span><FormAction action="schedule-install" confirm label="Let this computer run them" size="sm" icon={Play} title="Run scheduled jobs on this computer?" submit="Turn it on" description="It adds an entry to this computer's own scheduler that looks for due jobs every 15 minutes, also when OneCrew is closed. onecrew schedule uninstall removes it." fields={[]} onDone={reload} /></Notice> : null}
          <PageTabs label="Jobs and what they did" tabs={[
            { id: 'jobs', label: 'Jobs', content: () => <Card className="overflow-hidden">{d.jobs.length ? <Listed items={d.jobs} text={(j) => `${j.id} ${j.what} ${j.where} ${j.status}`} label="jobs" filter={{ label: 'State', of: (j) => jobState(j.state).text }}>{(shown) => <ul aria-label="Jobs" className="divide-y">{shown.map((j) => (
            <li key={j.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4">
              <div className="min-w-0 flex-1"><p className="break-words font-medium">{j.id}</p><p className="break-words text-sm text-muted-foreground">{j.what}, {j.delivers}, on {j.where}</p><p className="text-xs text-muted-foreground">{j.status} · next: {j.next}</p></div>
              <Badge variant={jobState(j.paused ? 'paused' : j.state).tone}>{jobState(j.paused ? 'paused' : j.state).text}</Badge>
              <div className="flex flex-wrap gap-1.5">
                {j.state !== 'running' ? <Button size="sm" variant="outline" onClick={() => void perform(() => act('schedule-run', { id: j.id }), reload)}><Play />Run now</Button> : null}
                <Button size="sm" variant="outline" onClick={() => void perform(() => act(j.paused ? 'schedule-resume' : 'schedule-pause', { id: j.id }), reload)}>{j.paused ? <><Clock />Resume</> : <><Pause />Pause</>}</Button>
                <ResultPlaces of={`job:${j.id}`} name={j.id} s={s} onDone={settings.reload} />
                <FormAction action="schedule-remove" extra={{ id: j.id }} confirm label="Remove" size="sm" variant="ghost" icon={Trash2} title={`Remove ${j.id}?`} submit="Remove it" description="It does not run again. What it did before stays in the history." fields={[]} onDone={reload} />
              </div>
            </li>))}</ul>}</Listed> : <EmptyState icon={CalendarClock} title="Nothing is scheduled" action={d.repository ? <AddJob d={d} s={s} onDone={reload} /> : null}>{d.repository ? 'Give a coding agent a task for the night, or have a check run every morning.' : 'Jobs belong to a repository, and this folder is not one.'}</EmptyState>}</Card> },
            { id: 'history', label: 'What they did', content: () => (d.runs.length ? <Card className="overflow-hidden"><CardHeader><CardTitle>What they did</CardTitle></CardHeader><Listed items={d.runs} text={(r) => `${r.job} ${r.outcome} ${r.said.join(' ')}`} label="job runs" size={10} filter={{ label: 'Result', of: (r) => ENDED[r.outcome]?.text ?? r.outcome }}>{(shown) => <ul aria-label="Job runs" className="divide-y border-t">{shown.map((r) => (
            <li key={r.job + r.at} className="px-5 py-3"><details><summary className="flex cursor-pointer flex-wrap items-center gap-3"><span className="font-medium">{r.job}</span><Badge variant={ENDED[r.outcome]?.tone ?? 'secondary'}>{ENDED[r.outcome]?.text ?? r.outcome}</Badge><span className="ml-auto text-xs text-muted-foreground">{when(r.at)}, {took(r.ms)}</span></summary>
              <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/50 p-3 font-mono text-xs">{r.said.join('\n') || 'It said nothing.'}</pre></details></li>))}</ul>}</Listed></Card> : <Card><EmptyState icon={Activity} title="No job has run yet">What each job did is listed here.</EmptyState></Card>) },
          ]} />
        </div>)}</Loader>
    </>
  );
}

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
