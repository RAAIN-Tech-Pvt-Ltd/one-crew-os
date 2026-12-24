// QA: choose cases, start them now or on a schedule, watch a run, and answer drafts and findings.
import { useEffect, useMemo, useState } from 'react';
import { CalendarClock, Check, ClipboardCheck, FileCheck2, Play, Smartphone, Trash2 } from 'lucide-react';
import { act, useApi, when } from '../api.ts';
import { setQuery, useLocation } from '../router.ts';
import { cn } from '../lib/utils.ts';
import { Badge, toneOf } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card } from '../components/ui/card.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog.tsx';
import { Field, Input, NativeSelect } from '../components/ui/input.tsx';
import { Tabs, TabsList, TabsTrigger } from '../components/ui/misc.tsx';
import { EmptyState, Loader, Notice, PageHeader, Section, perform } from '../components/app.tsx';
import { FormAction } from '../components/forms.tsx';
import { CASE_STATES, QaRunView } from './QaRun.tsx';

interface QaCase { id: string; name: string; target: string; project?: string; source?: string; tags: string[]; steps: string[]; expect: string[]; checks: { kind: string; value: string }[]; script?: boolean; last?: { run: string; state: string } }
interface RunLine { id: string; what: string; startedAt: number; state: string; trigger: string; summary: string; cases: { id: string; state: string }[] }
interface Draft { id: string; from: string; at: number; notes: string[]; cases: QaCase[] }
interface Finding { id: string; case: string; title: string; detail: string; severity: string; seen: number; lastSeen: number; item?: string; needsApproval?: boolean; wouldWrite?: string[] }
interface Data { problem?: string; projects: string[]; wrong: { file: string; errors: string[] }[]; cases: QaCase[]; runs: RunLine[]; drafts: Draft[]; findings: Finding[]; jobs: { id: string; at: string; what?: string; paused: boolean }[] }

const TARGETS: Record<string, string> = { web: 'Web', android: 'Android', ios: 'iOS', api: 'API' };
const groupOf = (c: QaCase): string => (!c.source ? 'Written by hand' : /^issue /.test(c.source) ? 'From issues' : /^module /.test(c.source) ? 'From the app' : 'From documents');

function Steps({ c }: { c: QaCase }) {
  return <div className="grid gap-4 text-sm sm:grid-cols-2"><Section title="Steps"><ol className="grid list-decimal gap-1 pl-5">{c.steps.map((s, i) => <li key={i}>{s}</li>)}</ol></Section><Section title="Expected"><ul className="grid list-disc gap-1 pl-5">{c.expect.map((s, i) => <li key={i}>{s}</li>)}{c.checks.map((k, i) => <li key={`k${i}`}>{k.kind}: {k.value}</li>)}</ul></Section></div>;
}

function Devices({ platforms }: { platforms: string[] }) {
  const data = useApi<{ devices: { id: string; name: string; platform: string; state: string; selectable: boolean; note?: string }[]; selected: string | null; missing: string[] }>('qa-devices');
  if (!data.data) return <span className="text-sm text-muted-foreground" role="status">{data.error ?? 'Looking for phones'}</span>;
  const mine = data.data.devices.filter((d) => platforms.includes(d.platform));
  if (!mine.length) return <span className="text-sm text-muted-foreground">{data.data.missing[0] ?? 'No phone or emulator was found.'}</span>;
  return <NativeSelect aria-label="Phone for these cases" className="w-auto max-w-full" value={mine.some((d) => d.id === data.data!.selected) ? data.data.selected! : ''} onChange={(e) => void perform(() => act('qa-device', { id: e.target.value }), data.reload)}><option value="" disabled>Choose a phone</option>{mine.map((d) => <option key={d.id} value={d.id} disabled={!d.selectable}>{d.name}{d.selectable ? '' : ` (${d.state})`}</option>)}</NativeSelect>;
}

const TIMES = [['daily 02:00', 'Every night at 2:00'], ['weekdays 07:00', 'Weekdays at 7:00'], ['weekly mon 07:00', 'Mondays at 7:00'], ['every 6h', 'Every 6 hours'], ['', 'Another time']] as const;
function ScheduleDialog({ cases, tag, onClose, onDone }: { cases: string[]; tag: string; onClose: () => void; onDone: () => void }) {
  const [pick, setPick] = useState<string>(TIMES[0][0]);
  const [own, setOwn] = useState('');
  const at = pick || own.trim();
  return (
    <Dialog open onOpenChange={(x) => { if (!x) onClose(); }}><DialogContent>
      <DialogHeader><DialogTitle>Run them on a schedule</DialogTitle><DialogDescription>{tag ? `Every case with the tag ${tag}, also ones added later.` : `${cases.length} ${cases.length === 1 ? 'case' : 'cases'}.`} The result comes to the Inbox. This computer has to be on.</DialogDescription></DialogHeader>
      <Field label="When" htmlFor="qa-when"><NativeSelect id="qa-when" value={pick} onChange={(e) => setPick(e.target.value)}>{TIMES.map(([v, name]) => <option key={name} value={v}>{name}</option>)}</NativeSelect></Field>
      {pick ? null : <Field label="Time" hint="Such as daily 02:00, weekdays 09:00 or every 30m" htmlFor="qa-own"><Input id="qa-own" value={own} onChange={(e) => setOwn(e.target.value)} /></Field>}
      <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={!at} onClick={async () => { if (await perform(() => act('qa-schedule', { ...(tag ? { tag } : { cases }), at }), onDone)) onClose(); }}>Schedule</Button></DialogFooter>
    </DialogContent></Dialog>
  );
}

function DraftCases({ onDone }: { onDone: () => void }) {
  return <FormAction action="qa-draft" label="Draft cases" icon={FileCheck2} title="Draft test cases" submit="Draft" onDone={() => { setQuery('view', 'drafts'); onDone(); }}
    description="They wait for you under Drafts. Nothing is written to the repository until you accept them."
    fields={[
      { name: 'source', label: 'From', kind: 'select', required: true, options: [{ value: 'document', label: 'A document' }, { value: 'issue', label: 'A GitHub issue' }, { value: 'module', label: 'The pages of a part of the app' }] },
      { name: 'document', label: 'Document', hint: 'A path in this repository. The model set for tests reads it, which can take a minute', placeholder: 'docs/requirements.md', required: true, when: (v) => v.source === 'document' },
      { name: 'issue', label: 'Issue number', required: true, when: (v) => v.source === 'issue' },
      { name: 'module', label: 'Folder', hint: 'One case for each page or screen found in it', placeholder: 'src/checkout', required: true, when: (v) => v.source === 'module' },
      { name: 'target', label: 'Tested on', kind: 'select', required: true, options: [{ value: 'web', label: 'Web' }, { value: 'android', label: 'Android' }, { value: 'ios', label: 'iOS' }] },
    ]} />;
}

function Cases({ d, onChanged }: { d: Data; onChanged: () => void }) {
  const [tag, setTag] = useState(''), [target, setTarget] = useState(''), [picked, setPicked] = useState<string[]>([]), [open, setOpen] = useState(''), [schedule, setSchedule] = useState(false), [busy, setBusy] = useState(false);
  const shown = d.cases.filter((c) => (!tag || c.tags.includes(tag)) && (!target || c.target === target));
  const chosen = d.cases.filter((c) => picked.includes(c.id));
  const groups = useMemo(() => { const m = new Map<string, QaCase[]>(); for (const c of shown) m.set(groupOf(c), [...(m.get(groupOf(c)) ?? []), c]); return [...m]; }, [d.cases, tag, target]);
  const phones = [...new Set(chosen.map((c) => c.target).filter((t) => t === 'android' || t === 'ios'))];
  if (!d.cases.length) return <Card><EmptyState icon={ClipboardCheck} title="No cases yet" action={<DraftCases onDone={onChanged} />}>Test cases in plain words are carried out on your real app, with a picture of every step. Draft them from a document, an issue or a part of the app.</EmptyState></Card>;
  const all = shown.length > 0 && shown.every((c) => picked.includes(c.id));
  const toggle = (ids: string[], on: boolean) => setPicked((p) => (on ? [...new Set([...p, ...ids])] : p.filter((x) => !ids.includes(x))));
  const start = async () => { setBusy(true); try { await perform(async () => { const r = await act<{ said: string; id: string }>('qa-start', { cases: chosen.map((c) => c.id) }); setQuery('run', r.id); return r; }, onChanged); } finally { setBusy(false); } };
  return (
    <div className="grid gap-4">
      <Card className="sticky top-0 z-10 flex flex-wrap items-center gap-2 p-3">
        <label className="flex items-center gap-2 px-1 text-sm"><input type="checkbox" className="size-4 accent-[var(--primary)]" checked={all} onChange={(e) => toggle(shown.map((c) => c.id), e.target.checked)} />All shown</label>
        <NativeSelect aria-label="Tag" className="w-auto" value={tag} onChange={(e) => setTag(e.target.value)}><option value="">Every tag</option>{[...new Set(d.cases.flatMap((c) => c.tags))].sort().map((t) => <option key={t}>{t}</option>)}</NativeSelect>
        <NativeSelect aria-label="Target" className="w-auto" value={target} onChange={(e) => setTarget(e.target.value)}><option value="">Every target</option>{[...new Set(d.cases.map((c) => c.target))].map((t) => <option key={t} value={t}>{TARGETS[t]}</option>)}</NativeSelect>
        {phones.length ? <span className="flex items-center gap-2"><Smartphone className="size-4 text-muted-foreground" aria-hidden /><Devices platforms={phones} /></span> : null}
        <span className="flex gap-2 sm:ml-auto"><Button variant="outline" disabled={!chosen.length} onClick={() => setSchedule(true)}><CalendarClock />Schedule</Button><Button disabled={!chosen.length || busy} onClick={() => void start()}><Play />{chosen.length ? `Run ${chosen.length} ${chosen.length === 1 ? 'case' : 'cases'}` : 'Run'}</Button></span>
      </Card>
      {groups.map(([name, cases]) => <Card key={name} className="overflow-hidden"><h2 className="border-b px-4 py-3 text-sm font-medium text-muted-foreground">{name}</h2><ul className="divide-y" aria-label={name}>{cases.map((c) => (
        <li key={c.id} className="grid gap-3 p-4">
          <div className="flex items-start gap-3">
            <input type="checkbox" className="mt-1 size-4 shrink-0 accent-[var(--primary)]" aria-label={`Choose ${c.name}`} checked={picked.includes(c.id)} onChange={(e) => toggle([c.id], e.target.checked)} />
            <button type="button" className="grid min-w-0 flex-1 gap-1 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-ring" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? '' : c.id)}><span className="font-medium leading-snug">{c.name}</span><span className="text-sm text-muted-foreground">{TARGETS[c.target]}, {c.steps.length} {c.steps.length === 1 ? 'step' : 'steps'}{c.tags.length ? `, ${c.tags.join(', ')}` : ''}{c.source ? `, ${c.source}` : ''}{c.script ? ', repeats without a model' : ''}</span></button>
            {c.last ? <button type="button" className="rounded-md focus-visible:outline-2 focus-visible:outline-ring" onClick={() => { setQuery('run', c.last!.run); setQuery('case', c.id); }}><Badge variant={CASE_STATES[c.last.state]?.tone ?? 'secondary'}>{CASE_STATES[c.last.state]?.name}</Badge><span className="sr-only">, open its last run</span></button> : null}
          </div>
          {open === c.id ? <div className="pl-7"><Steps c={c} /></div> : null}
        </li>))}</ul></Card>)}
      {schedule ? <ScheduleDialog cases={chosen.map((c) => c.id)} tag={tag && all && chosen.length === shown.length && !target ? tag : ''} onClose={() => setSchedule(false)} onDone={onChanged} /> : null}
      {d.jobs.length ? <Card className="p-4"><Section title="On a schedule"><ul className="grid gap-1 text-sm" aria-label="On a schedule">{d.jobs.map((j) => <li key={j.id}><span className="font-medium">{j.at}</span>: {j.what}{j.paused ? ' (paused)' : ''}</li>)}</ul></Section><p className="mt-3 text-sm text-muted-foreground">Pause or remove one with <code>onecrew schedule</code>.</p></Card> : null}
    </div>
  );
}

function Runs({ runs }: { runs: RunLine[] }) {
  if (!runs.length) return <Card><EmptyState icon={Play} title="No runs yet">Choose cases and run them; you can watch the screen as it happens.</EmptyState></Card>;
  return (
    <Card className="overflow-hidden"><ul aria-label="Runs" className="divide-y">{runs.map((r) => (
      <li key={r.id}><button type="button" onClick={() => setQuery('run', r.id)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 p-4 text-left transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring">
        <Badge variant={r.state === 'running' ? 'info' : r.cases.some((c) => c.state === 'failed') ? 'destructive' : r.cases.every((c) => c.state === 'passed') ? 'success' : 'warning'}>{r.state === 'running' ? 'Running' : r.summary}</Badge>
        <span className="min-w-0 break-words font-medium">{r.what}</span><span className="text-sm text-muted-foreground sm:ml-auto">{r.trigger === 'schedule' ? 'on a schedule' : r.trigger === 'fix' ? 'after a fix' : 'by hand'}, {when(r.startedAt)}</span></button></li>))}</ul></Card>
  );
}

function Findings({ list, onChanged }: { list: Finding[]; onChanged: () => void }) {
  const [file, setFile] = useState<Finding | null>(null);
  if (!list.length) return <Card><EmptyState icon={Check} title="Nothing is broken">A case that fails is listed here once, however often it fails.</EmptyState></Card>;
  return (
    <><ul className="grid gap-4" aria-label="Findings">{list.map((f) => (
      <li key={f.id}><Card className="grid gap-3 p-5"><div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><Badge variant={toneOf(f.severity)} className="capitalize">{f.severity}</Badge><span>Seen {f.seen} {f.seen === 1 ? 'time' : 'times'}, last {when(f.lastSeen)}</span></div>
        <h2 className="font-medium leading-snug">{f.title}</h2><p className="break-words text-sm text-muted-foreground">{f.detail}</p>
        {f.item ? <div className="flex flex-wrap gap-2">{f.needsApproval ? <Button size="sm" onClick={() => setFile(f)}><FileCheck2 />{f.wouldWrite?.[0]?.startsWith('would write') ? 'Review the change' : 'File issue'}</Button> : null}<Button asChild size="sm" variant="outline"><a href="/app/inbox">Open in the Inbox</a></Button></div> : null}</Card></li>))}</ul>
      {file ? <Dialog open onOpenChange={(x) => { if (!x) setFile(null); }}><DialogContent className="max-w-2xl"><DialogHeader><DialogTitle>{file.wouldWrite?.[0]?.startsWith('would write') ? 'Update the script?' : 'File this issue?'}</DialogTitle><DialogDescription>{file.wouldWrite?.[0]?.replace(/^would /, 'It would ')}</DialogDescription></DialogHeader><pre tabIndex={0} aria-label="What is written" className="max-h-[50vh] overflow-auto whitespace-pre-wrap rounded-lg border bg-muted/40 p-3 font-mono text-xs">{file.wouldWrite?.slice(2).join('\n')}</pre><DialogFooter><Button variant="outline" onClick={() => setFile(null)}>Cancel</Button><Button onClick={async () => { if (await perform(() => act('inbox-approve', { id: file.item, confirm: true }), onChanged)) setFile(null); }}>{file.wouldWrite?.[0]?.startsWith('would write') ? 'Update' : 'File issue'}</Button></DialogFooter></DialogContent></Dialog> : null}</>
  );
}

function Drafts({ list, onChanged }: { list: Draft[]; onChanged: () => void }) {
  const [left, setLeft] = useState<string[]>([]);
  if (!list.length) return <Card><EmptyState icon={FileCheck2} title="No drafts wait for you" action={<DraftCases onDone={onChanged} />}>Drafted cases are written to the repository only when you accept them.</EmptyState></Card>;
  return <ul className="grid gap-4" aria-label="Drafts">{list.map((d) => {
    const take = d.cases.filter((c) => !left.includes(`${d.id}/${c.id}`)).map((c) => c.id);
    return (
      <li key={d.id}><Card className="overflow-hidden"><div className="flex flex-wrap items-center gap-2 border-b p-4"><h2 className="mr-auto font-medium">From {d.from}</h2><Button size="sm" variant="ghost" onClick={() => void perform(() => act('qa-reject', { id: d.id }), onChanged)}><Trash2 />Discard</Button><Button size="sm" disabled={!take.length} onClick={() => void perform(() => act('qa-accept', { id: d.id, ...(take.length === d.cases.length ? {} : { cases: take }) }), onChanged)}><Check />Accept {take.length}</Button></div>
        <ul className="divide-y">{d.cases.map((c) => { const key = `${d.id}/${c.id}`; return <li key={c.id} className={cn('flex gap-3 p-4', left.includes(key) && 'opacity-60')}><input type="checkbox" className="mt-1 size-4 shrink-0 accent-[var(--primary)]" aria-label={`Keep ${c.name}`} checked={!left.includes(key)} onChange={(e) => setLeft((l) => (e.target.checked ? l.filter((x) => x !== key) : [...l, key]))} /><div className="grid min-w-0 flex-1 gap-3"><p className="font-medium leading-snug">{c.name}</p><Steps c={c} /></div></li>; })}</ul>
        {d.notes.length ? <ul className="grid gap-1 border-t p-4 text-sm text-muted-foreground">{d.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}</Card></li>);
  })}</ul>;
}

const VIEWS = ['cases', 'runs', 'findings', 'drafts'] as const;
export function QaPage() {
  const data = useApi<Data>('qa'), { reload } = data;
  const { query } = useLocation();
  const run = query.get('run'), view = VIEWS.find((v) => v === query.get('view')) ?? 'cases', going = data.data?.runs.some((r) => r.state === 'running') === true;
  useEffect(() => { if (!going || run) return; const t = setInterval(reload, 2000); return () => clearInterval(t); }, [going, run, reload]);
  if (run) return <QaRunView id={run} />;
  const count = (n: number | undefined) => (n ? <span className="rounded-full bg-background px-1.5 text-xs tabular-nums">{n}</span> : null);
  return (
    <>
      <PageHeader icon={ClipboardCheck} title="QA" description="Test cases in plain words, carried out on your real app while you watch." actions={<>
        <Tabs value={view} onValueChange={(v) => setQuery('view', v === 'cases' ? '' : v)}><TabsList><TabsTrigger value="cases">Cases</TabsTrigger><TabsTrigger value="runs">Runs</TabsTrigger><TabsTrigger value="findings">Findings{count(data.data?.findings.length)}</TabsTrigger><TabsTrigger value="drafts">Drafts{count(data.data?.drafts.length)}</TabsTrigger></TabsList></Tabs>
        <DraftCases onDone={reload} /></>} />
      <Loader loaded={data}>{(d) => (
        <div className="grid gap-4">
          {d.problem ? <Notice>{d.problem}</Notice> : d.cases.length && !d.projects.length ? <Notice>No project says how its app is reached. Add its address to .onecrew/qa.json, such as {'{"version":1,"projects":{"web":{"url":"http://localhost:3000"}}}'}.</Notice> : null}
          {d.wrong.length ? <Notice>{d.wrong.map((w) => `${w.file}: ${w.errors.join('; ')}`).join('. ')}</Notice> : null}
          {view === 'cases' ? <Cases d={d} onChanged={reload} /> : view === 'runs' ? <Runs runs={d.runs} /> : view === 'findings' ? <Findings list={d.findings} onChanged={reload} /> : <Drafts list={d.drafts} onChanged={reload} />}
        </div>)}</Loader>
    </>
  );
}
