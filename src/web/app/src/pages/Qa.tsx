// QA: choose cases, start them now or on a schedule, watch a run, and answer drafts and findings.
import { Picks } from '../components/Picks.tsx';
import { useEffect, useMemo, useState } from 'react';
import { CalendarClock, Check, ClipboardCheck, FileCheck2, Play, Smartphone, Trash2 } from 'lucide-react';
import { act, can, useApi, when } from '../api.ts';
import { SayWhere, type AppPlace } from '../components/AppPlace.tsx';
import { TestAccounts, type TestAccount } from '../components/TestAccounts.tsx';
import { setQuery, useLocation } from '../router.ts';
import { cn } from '../lib/utils.ts';
import { Badge, toneOf } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card } from '../components/ui/card.tsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/ui/dialog.tsx';
import { Field, Input, NativeSelect } from '../components/ui/input.tsx';

import { EmptyState, Loader, Notice, PageHeader, Section, perform } from '../components/app.tsx';
import { FormAction } from '../components/forms.tsx';
import { ListBar, Listed, Pager, useList } from '../components/list.tsx';
import { CASE_STATES, QaRunView } from './QaRun.tsx';
import { MakeDialog, type Draft as Making } from '../components/Make.tsx';
import type { MySettings } from '../components/choices.tsx';
import { PullTests } from './QaPulls.tsx';
import { RepositoryTests } from './Tests.tsx';

interface QaCase { id: string; name: string; target: string; project?: string; source?: string; tags: string[]; steps: string[]; expect: string[]; checks: { kind: string; value: string }[]; script?: boolean; last?: { run: string; state: string } }
interface RunLine { id: string; what: string; startedAt: number; state: string; trigger: string; summary: string; cases: { id: string; state: string }[] }
interface Draft { id: string; from: string; at: number; notes: string[]; cases: QaCase[] }
interface Finding { id: string; case: string; title: string; detail: string; severity: string; seen: number; lastSeen: number; item?: string; needsApproval?: boolean; draft?: Making; again?: string; rework?: boolean; wouldWrite?: string[] }
interface Data { problem?: string; apps: AppPlace[]; accounts?: TestAccount[]; environments?: string[]; wrong: { file: string; errors: string[] }[]; cases: QaCase[]; runs: RunLine[]; drafts: Draft[]; findings: Finding[]; jobs: { id: string; at: string; what?: string; paused: boolean }[] }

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
      { name: 'source', label: 'From', kind: 'select', required: true, options: [{ value: 'prompt', label: 'My own words' }, { value: 'document', label: 'A document' }, { value: 'issue', label: 'A GitHub issue' }, { value: 'module', label: 'The pages of a part of the app' }] },
      { name: 'prompt', label: 'What to test', kind: 'area', hint: 'The model set for tests writes the steps, which can take a minute', placeholder: 'A guest can check out with a coupon, and an expired one is refused', required: true, when: (v) => v.source === 'prompt' },
      { name: 'document', label: 'Document', hint: 'A path in this repository. The model set for tests reads it, which can take a minute', placeholder: 'docs/requirements.md', required: true, when: (v) => v.source === 'document' },
      { name: 'issue', label: 'Issue number', required: true, when: (v) => v.source === 'issue' },
      { name: 'module', label: 'Folder', hint: 'One case for each page or screen found in it', placeholder: 'src/checkout', required: true, when: (v) => v.source === 'module' },
      { name: 'target', label: 'Tested on', kind: 'select', required: true, options: [{ value: 'web', label: 'Web' }, { value: 'android', label: 'Android' }, { value: 'ios', label: 'iOS' }] },
    ]} />;
}

function Cases({ d, onChanged }: { d: Data; onChanged: () => void }) {
  const [tag, setTag] = useState(''), [target, setTarget] = useState(''), [picked, setPicked] = useState<string[]>([]), [open, setOpen] = useState(''), [schedule, setSchedule] = useState(false), [busy, setBusy] = useState(false);
  const list = useList(d.cases.filter((c) => (!tag || c.tags.includes(tag)) && (!target || c.target === target)), (c) => `${c.id} ${c.name} ${c.tags.join(' ')} ${c.source ?? ''}`, { size: 25 });
  const shown = list.shown;
  const chosen = d.cases.filter((c) => picked.includes(c.id));
  const groups = useMemo(() => { const m = new Map<string, QaCase[]>(); for (const c of shown) m.set(groupOf(c), [...(m.get(groupOf(c)) ?? []), c]); return [...m]; }, [d.cases, tag, target, list.q, list.page]);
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
        <ListBar list={list} label="cases" inline />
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
      {!shown.length ? <p className="py-8 text-center text-sm text-muted-foreground">No case matches.</p> : null}
      <Pager list={list} label="cases" loose />
      {schedule ? <ScheduleDialog cases={chosen.map((c) => c.id)} tag={tag && all && chosen.length === list.found && !list.q && !target ? tag : ''} onClose={() => setSchedule(false)} onDone={onChanged} /> : null}
      {d.jobs.length ? <Card className="p-4"><Section title="On a schedule"><ul className="grid gap-1 text-sm" aria-label="On a schedule">{d.jobs.map((j) => <li key={j.id}><span className="font-medium">{j.at}</span>: {j.what}{j.paused ? ' (paused)' : ''}</li>)}</ul></Section><p className="mt-3 text-sm text-muted-foreground">Pause or remove one with <code>onecrew schedule</code>.</p></Card> : null}
    </div>
  );
}

function Runs({ runs }: { runs: RunLine[] }) {
  if (!runs.length) return <Card><EmptyState icon={Play} title="No runs yet">Choose cases and run them; you can watch the screen as it happens.</EmptyState></Card>;
  return (
    <Card className="overflow-hidden"><Listed items={runs} text={(r) => `${r.id} ${r.what} ${r.summary} ${r.trigger} ${r.cases.map((c) => c.id).join(' ')}`} label="runs" filter={{ label: 'Started', of: (r) => r.trigger }}>{(shown) => <ul aria-label="Runs" className="divide-y">{shown.map((r) => (
      <li key={r.id}><button type="button" onClick={() => setQuery('run', r.id)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 p-4 text-left transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring">
        <Badge variant={r.state === 'running' ? 'info' : r.cases.some((c) => c.state === 'failed') ? 'destructive' : r.cases.every((c) => c.state === 'passed') ? 'success' : 'warning'}>{r.state === 'running' ? 'Running' : r.summary}</Badge>
        <span className="min-w-0 break-words font-medium">{r.what}</span><span className="text-sm text-muted-foreground sm:ml-auto">{r.trigger === 'schedule' ? 'on a schedule' : r.trigger === 'fix' ? 'after a fix' : r.trigger === 'pull' ? 'for a pull request' : 'by hand'}, {when(r.startedAt)}</span></button></li>))}</ul>}</Listed></Card>
  );
}

function FileDialog({ f, onClose, onDone }: { f: Finding; onClose: () => void; onDone: () => void }) {
  const settings = useApi<MySettings>(f.draft ? 'my-settings' : null).data;
  if (f.draft) return <MakeDialog id={f.item!} draft={f.draft} settings={settings} {...(f.again ? { again: f.again } : {})} onClose={onClose} onDone={onDone} />;
  const file = async () => { if (await perform(() => act('inbox-approve', { id: f.item!, confirm: true }), onDone)) onClose(); };
  return (
    <Dialog open onOpenChange={(x) => { if (!x) onClose(); }}><DialogContent className="max-w-2xl">
      <DialogHeader><DialogTitle>{f.rework ? 'Let an agent fix it?' : 'Update the script?'}</DialogTitle><DialogDescription>{f.wouldWrite?.[0]}</DialogDescription></DialogHeader>
      <pre tabIndex={0} aria-label="What is written" className="max-h-[40vh] overflow-auto whitespace-pre-wrap rounded-lg border bg-muted/40 p-3 font-mono text-xs">{f.wouldWrite?.slice(2).join('\n')}</pre>
      <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button onClick={() => void file()}>{f.rework ? 'Start the agent' : 'Update it'}</Button></DialogFooter>
    </DialogContent></Dialog>
  );
}

const KIND: Record<string, string> = { bug: 'Bug', improvement: 'Improvement', gap: 'Something missing' };
function Findings({ list, onChanged }: { list: Finding[]; onChanged: () => void }) {
  const [file, setFile] = useState<Finding | null>(null);
  if (!list.length) return <Card><EmptyState icon={Check} title="Nothing is broken">A case that fails, and what a test noticed on the way, is listed here once with the issue it would file.</EmptyState></Card>;
  return (
    <><Listed items={list} text={(f) => `${f.title} ${f.detail} ${f.case} ${f.severity}`} label="findings" size={10} filter={{ label: 'Kind', of: (f) => KIND[f.draft?.type ?? ''] ?? 'Other' }} loose>{(shown) => <ul className="grid gap-4" aria-label="Findings">{shown.map((f) => (
      <li key={f.id}><Card className="grid gap-3 p-5"><div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><Badge variant={toneOf(f.severity)} className="capitalize">{f.severity}</Badge>{f.draft?.type ? <Badge>{KIND[f.draft.type] ?? f.draft.type}</Badge> : null}<span>Seen {f.seen} {f.seen === 1 ? 'time' : 'times'}, last {when(f.lastSeen)}</span></div>
        <h2 className="font-medium leading-snug">{f.title}</h2><p className="break-words text-sm text-muted-foreground">{f.detail}</p>
        {f.item ? <div className="flex flex-wrap gap-2">{f.needsApproval ? <Button size="sm" onClick={() => setFile(f)}><FileCheck2 />{f.draft ? 'Create GitHub issue' : f.rework ? 'Let an agent fix it' : 'Review the change'}</Button> : null}<Button asChild size="sm" variant="outline"><a href={`/app/inbox?item=${f.item}`}>Open in the Inbox</a></Button></div> : null}</Card></li>))}</ul>}</Listed>
      {file ? <FileDialog f={file} onClose={() => setFile(null)} onDone={onChanged} /> : null}</>
  );
}

function Drafts({ list, onChanged }: { list: Draft[]; onChanged: () => void }) {
  const [left, setLeft] = useState<string[]>([]);
  if (!list.length) return <Card><EmptyState icon={FileCheck2} title="No drafts wait for you" action={<DraftCases onDone={onChanged} />}>Drafted cases are written to the repository only when you accept them.</EmptyState></Card>;
  return <ul className="grid gap-4" aria-label="Drafts">{list.map((d) => {
    const take = d.cases.filter((c) => !left.includes(`${d.id}/${c.id}`)).map((c) => c.id);
    return (
      <li key={d.id}><Card className="overflow-hidden"><div className="flex flex-wrap items-center gap-2 border-b p-4"><h2 className="mr-auto font-medium">From {d.from}</h2><Button size="sm" variant="ghost" onClick={() => void perform(() => act('qa-reject', { id: d.id }), onChanged)}><Trash2 />Discard</Button><Button size="sm" variant="outline" onClick={() => void perform(async () => { const r = await act<{ said: string; id: string }>('qa-start', { draft: d.id }); setQuery('run', r.id); return r; }, onChanged)}><Play />Try without saving</Button><Button size="sm" disabled={!take.length} onClick={() => void perform(() => act('qa-accept', { id: d.id, ...(take.length === d.cases.length ? {} : { cases: take }) }), onChanged)}><Check />Accept {take.length}</Button></div>
        <ul className="divide-y">{d.cases.map((c) => { const key = `${d.id}/${c.id}`; return <li key={c.id} className={cn('flex gap-3 p-4', left.includes(key) && 'opacity-60')}><input type="checkbox" className="mt-1 size-4 shrink-0 accent-[var(--primary)]" aria-label={`Keep ${c.name}`} checked={!left.includes(key)} onChange={(e) => setLeft((l) => (e.target.checked ? l.filter((x) => x !== key) : [...l, key]))} /><div className="grid min-w-0 flex-1 gap-3"><p className="font-medium leading-snug">{c.name}</p><Steps c={c} /></div></li>; })}</ul>
        {d.notes.length ? <ul className="grid gap-1 border-t p-4 text-sm text-muted-foreground">{d.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}</Card></li>);
  })}</ul>;
}

const VIEWS = ['pulls', 'cases', 'runs', 'findings', 'drafts', 'repository'] as const;
export function QaPage() {
  const data = useApi<Data>('qa'), { reload } = data;
  const { query } = useLocation();
  const run = query.get('run'), view = VIEWS.find((v) => v === query.get('view')) ?? 'cases', going = data.data?.runs.some((r) => r.state === 'running') === true;
  useEffect(() => { if (!going || run) return; const t = setInterval(reload, 2000); return () => clearInterval(t); }, [going, run, reload]);
  if (run) return <QaRunView id={run} />;
  const count = (n: number | undefined) => (n ? <span className="rounded-full bg-background px-1.5 text-xs tabular-nums">{n}</span> : null);
  return (
    <>
      <PageHeader icon={ClipboardCheck} title="Tests" description="Test cases in plain words, carried out on your real app while you watch." actions={<>
        <Picks label="What to show" value={view} onChange={(v) => setQuery('view', v === 'cases' ? '' : v)} options={[{ value: 'pulls', label: 'Pull requests' }, { value: 'cases', label: 'Cases' }, { value: 'runs', label: 'Runs' }, { value: 'findings', label: <>Findings{count(data.data?.findings.length)}</> }, { value: 'drafts', label: <>Drafts{count(data.data?.drafts.length)}</> }, { value: 'repository', label: 'Repository tests' }]} />
        {view === 'repository' || view === 'pulls' ? null : <DraftCases onDone={reload} />}</>} />
      {view === 'repository' ? <RepositoryTests /> : view === 'pulls' ? <PullTests /> : <Loader loaded={data}>{(d) => (
        <div className="grid gap-4">
          {d.problem ? <Notice>{d.problem}</Notice> : !d.apps.length ? <Notice><span className="mb-2 block">Tests need to know where your app answers.</span>{can('qa-app') ? <SayWhere apps={d.apps} onDone={reload} /> : null}</Notice>
            : view === 'cases' ? <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">Tests open {d.apps.map((a) => a.url ?? `the app of ${a.name}`).join(', ')}{can('qa-app') ? <SayWhere apps={d.apps} onDone={reload} /> : null}</p> : null}
          {d.wrong.length ? <Notice>{d.wrong.map((w) => `${w.file}: ${w.errors.join('; ')}`).join('. ')}</Notice> : null}
          {view === 'cases' ? <><Cases d={d} onChanged={reload} /><TestAccounts list={d.accounts ?? []} projects={d.apps.map((a) => a.name)} environments={d.environments ?? []} onDone={reload} /></> : view === 'runs' ? <Runs runs={d.runs} /> : view === 'findings' ? <Findings list={d.findings} onChanged={reload} /> : <Drafts list={d.drafts} onChanged={reload} />}
        </div>)}</Loader>}
    </>
  );
}
