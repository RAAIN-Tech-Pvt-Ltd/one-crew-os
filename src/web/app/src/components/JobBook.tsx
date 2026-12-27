// Scheduled jobs: yours, the ready-made ones to start from, what they did and what was changed. The same on a person's
// own computer and on the company server; which jobs are possible, and why one is not, comes with the data.
import { useEffect, useState, type ReactNode } from 'react';
import { Activity, CalendarClock, Clock, Copy, History, LayoutTemplate, Pause, Pencil, Play, Plus, Save, Share2, Sparkles, Trash2, Undo2 } from 'lucide-react';
import { act, can, useApi, when } from '../api.ts';
import { navigate } from '../router.ts';
import { cadence, onDay } from '../words.ts';
import { EmptyState, Loader, Notice, perform } from './app.tsx';
import { agentFields, agentName, ResultPlaces, type AgentAccount, type Models, type MySettings } from './choices.tsx';
import { FormAction, type FormField, type Values } from './forms.tsx';
import { Listed, ListBar, Pager, useList } from './list.tsx';
import { Markdown } from './Markdown.tsx';
import { PageTabs } from './PageTabs.tsx';
import { Badge, type Tone } from './ui/badge.tsx';
import { Button } from './ui/button.tsx';
import { Card } from './ui/card.tsx';
import { NativeSelect } from './ui/input.tsx';

type Kind = 'briefing' | 'agent' | 'check' | 'pulls';
interface Question { name: string; label: string; kind: 'text' | 'area' | 'number' | 'choice' | 'repository' | 'person' | 'folder'; example?: string; options?: string[]; value?: string; optional?: boolean }
interface Ready {
  name: string; title: string; gives: string; sample: string[]; departments: string[]; kind: Kind; needs: string[]; at: string; budget: number; mode?: string; questions: Question[]; task: string; starter?: boolean;
  from: 'built-in' | 'company' | 'mine'; yours: boolean; by?: string; audience?: string; waiting?: boolean; locked?: string[]; hidden?: boolean; mayChange?: boolean; mayShare?: boolean;
}
interface Job {
  id: string; title: string; kind: Kind | 'command' | 'other'; task: string; at: string; next: number[]; paused: boolean; until?: string; missed: string; seen: string; once: boolean; repo?: string; agent?: string; account?: string; model?: string;
  mode?: string; check?: string; budget?: number; lastRun?: number; running: boolean; undo: boolean; from?: string; newer?: string; locked: string[];
}
interface Book {
  zone: string; jobs: Job[]; changes: { at: number; job: string; title: string; what: string; back: boolean }[]; library: Ready[]; missing: Partial<Record<Kind, { why: string; go: string }>>; departments: { id: string; name: string }[]; people: string[];
  folders: { value: string; label: string }[]; repos: string[]; agents: AgentAccount[]; audiences: { id: string; name: string; waits: boolean }[]; mayHide: boolean; checks: { value: string; label: string }[]; modes: { value: string; label: string }[]; spent?: { usd: number; limit: number };
}
interface Run { job: string; title: string; at: number; ms: number; outcome: string; said: string[]; report: boolean }

const KIND: Record<string, { name: string; does: string }> = {
  briefing: { name: 'Report', does: 'Reads the records, documents, Drive files and GitHub work you may open, and writes a report. It changes nothing.' },
  agent: { name: 'Coding agent', does: 'A coding agent works on a fresh copy of the repository.' },
  check: { name: 'Check', does: 'Runs a check of the repository and reports what it finds.' },
  pulls: { name: 'Tests', does: 'Tests each open pull request and writes the result on it.' },
  command: { name: 'Command', does: 'Runs a command of yours.' }, other: { name: 'Job', does: 'Set up on another page.' },
};
const LEAVES: Record<string, string> = { report: 'It leaves a report and changes no file.', propose: 'It leaves a draft pull request, which waits for a person.', branch: 'It pushes a branch.' };
const LOCKS: Record<string, string> = { task: 'The task', mode: 'What it leaves', budget: 'The spending limit', at: 'The time' };
const ENDED: Record<string, { text: string; tone: Tone }> = { passed: { text: 'Nothing to do', tone: 'success' }, found: { text: 'Done', tone: 'info' }, failed: { text: 'Failed', tone: 'destructive' }, timeout: { text: 'Took too long', tone: 'destructive' }, waiting: { text: 'Waiting', tone: 'warning' } };
const took = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

const timeField = (d: Book, at: string, once = false): FormField => ({ name: 'at', label: 'When it runs', kind: 'when', value: at, zone: d.zone, once });
const missedField = (now = 'once'): FormField => ({ name: 'missed', label: 'If its time passes while nothing can run it', kind: 'select', value: now, options: [{ value: 'once', label: 'Run it once, as soon as possible' }, { value: 'skip', label: 'Leave it out and wait for the next time' }] });
const limitField = (kind: string, now: number): FormField => (kind === 'briefing'
  ? { name: 'budget', label: 'Pause it when one report costs more than, in US dollars', kind: 'number', value: String(now), required: true, hint: 'A usual report costs a few cents. 0 is no limit' }
  : { name: 'budget', label: 'Most to spend on one run, in US dollars', kind: 'number', value: String(now), required: true, hint: 'It stops there and keeps what it did. A small fix usually needs 1 to 3' });
const repoField = (d: Book, now?: string): FormField[] => (d.repos.length ? [{ name: 'repo', label: 'Repository it works in', kind: 'select', value: now ?? d.repos[0]!, options: d.repos }] : []);
const modeField = (d: Book, now: string): FormField => ({ name: 'mode', label: 'What it leaves', kind: 'select', value: now, options: d.modes });
const withAgent = (d: Book, models: Models | undefined, now?: { account?: string; model?: string }): FormField[] => agentFields({ accounts: d.agents, models, any: 'Whichever is connected and has room', sizes: true, ...(now ? { now } : {}) });

function questionField(q: Question, d: Book): FormField {
  const base = { name: `answer_${q.name}`, label: q.label, value: q.value ?? '', ...(q.optional ? {} : { required: true }), ...(q.example ? { placeholder: q.example, hint: `Such as: ${q.example}` } : {}) };
  if (q.kind === 'choice') return { ...base, kind: 'select', value: q.value ?? q.options?.[0] ?? '', options: q.options ?? [] };
  if (q.kind === 'repository' && d.repos.length) return { ...base, kind: 'select', value: d.repos[0]!, options: d.repos };
  if (q.kind === 'person' && d.people.length) return { ...base, kind: 'select', value: d.people[0]!, options: d.people };
  if (q.kind === 'folder' && d.folders.length) return { ...base, kind: 'tree', options: d.folders.map((f) => ({ value: f.label, label: f.label })) };
  return { ...base, kind: q.kind === 'area' ? 'area' : q.kind === 'number' ? 'number' : 'text' };
}
const lockedNote = (locked: readonly string[] | undefined) => (locked?.length ? `Your company keeps this as it is: ${locked.map((k) => LOCKS[k]?.toLowerCase()).join(', ')}.` : '');
const Fix = ({ go }: { go: string }) => (go ? <Button size="sm" variant="outline" className="mt-2" onClick={() => navigate(go)}>Put it right</Button> : null);

function NewJob({ d, models, onDone, variant = 'outline' }: { d: Book; models: Models | undefined; onDone: () => void; variant?: 'default' | 'outline' }) {
  const kinds = (['briefing', 'agent', 'check', 'pulls'] as const).filter((k) => !d.missing[k]);
  if (!kinds.length) return null;
  const is = (...of: string[]) => (v: Values) => of.includes(String(v.kind));
  return <FormAction action="job-new" confirm label="Write your own" icon={Plus} variant={variant} title="Write your own job" submit="Add it" onDone={onDone} fields={[
    { name: 'kind', label: 'What it does', kind: 'select', options: kinds.map((k) => ({ value: k, label: { briefing: 'Writes me a report', agent: 'A coding agent does a task', check: 'Runs a check', pulls: 'Tests open pull requests' }[k] })) },
    { name: 'title', label: 'Name', required: true, placeholder: 'Weekly customer summary' },
    { name: 'task', label: 'What it does', kind: 'area', required: true, placeholder: 'Sum up what customers asked for this week, the most frequent first', when: is('briefing', 'agent') },
    { name: 'check', label: 'Which check', kind: 'select', options: d.checks, when: is('check') },
    ...repoField(d).map((f) => ({ ...f, when: is('agent') })), { ...modeField(d, 'report'), when: is('agent') },
    timeField(d, 'weekdays 09:00', true), missedField(),
    { ...limitField('agent', 1), hint: 'A usual report costs a few cents, a small fix 1 to 3', when: is('briefing', 'agent') },
    ...withAgent(d, models).map((f) => ({ ...f, when: (v: Values) => v.kind === 'agent' && (!f.when || f.when(v)) })),
  ]} />;
}

function EditJob({ j, d, models, onDone }: { j: Job; d: Book; models: Models | undefined; onDone: () => void }) {
  const may = (k: string) => !j.locked.includes(k), works = j.kind === 'agent' || j.kind === 'briefing';
  return <FormAction action="job-edit" extra={{ id: j.id, seen: j.seen }} label="Edit" size="sm" icon={Pencil} title={`Edit ${j.title}`} submit="Save" onDone={onDone}
    description={[j.running ? 'It is running now. That run ends as it was.' : 'It counts from the next run, and you can undo it.', lockedNote(j.locked)].filter(Boolean).join(' ')} fields={[
      { name: 'title', label: 'Name', required: true, value: j.title },
      ...(works && may('task') ? [{ name: 'task', label: 'What it does', kind: 'area' as const, required: true, value: j.task }] : []),
      ...(j.kind === 'check' ? [{ name: 'check', label: 'Which check', kind: 'select' as const, value: j.check ?? '', options: d.checks }] : []),
      ...(j.kind === 'agent' ? [...repoField({ ...d, repos: j.repo && d.repos.length && !d.repos.includes(j.repo) ? [j.repo, ...d.repos] : d.repos }, j.repo), ...(may('mode') ? [modeField({ ...d, modes: d.modes.some((m) => m.value === j.mode) ? d.modes : [...d.modes, { value: j.mode ?? '', label: 'As it is now' }] }, j.mode ?? 'report')] : [])] : []),
      ...(may('at') ? [timeField(d, j.at, true)] : []), missedField(j.missed),
      ...(works && may('budget') ? [limitField(j.kind, j.budget ?? 0)] : []),
      ...(j.kind === 'agent' ? withAgent(d, models, { account: j.account ?? '', model: j.model ?? '' }) : []),
    ]} />;
}

const audienceField = (d: Book, now: string): FormField => ({ name: 'audience', label: 'Who can use it', kind: 'select', value: now, options: [{ value: 'me', label: 'Only me' }, ...d.audiences.map((a) => ({ value: a.id, label: `${a.name}${a.waits ? ' (after a yes from an owner or its lead)' : ''}` }))] });
const lockField = (now: readonly string[] = []): FormField => ({ name: 'locked', label: 'Others may not change', kind: 'checks', value: [...now], options: Object.entries(LOCKS).map(([value, label]) => ({ value, label })), when: (v) => v.audience !== 'me' });
const ASK = 'Write a word in braces, such as {customer}, where it should ask each person for something';

function JobRow({ j, d, s, models, on, setOn, reload, again }: { j: Job; d: Book; s: MySettings | undefined; models: Models | undefined; on: boolean; setOn: (v: boolean) => void; reload: () => void; again: () => void }) {
  const [more, setMore] = useState(false), set = (what: string) => void perform(() => act('job-set', { id: j.id, what }), reload), over = j.once && !j.paused && !j.next.length;
  const state: [string, Tone] | undefined = j.running ? ['Running', 'info'] : j.paused ? [j.until ? `Paused until ${j.until}` : 'Paused', 'secondary'] : over ? ['Ran once', 'secondary'] : undefined;
  return (
    <li className="grid gap-3 p-4">
      <div className="flex flex-wrap items-start gap-3">
        <input type="checkbox" className="mt-1 size-4 accent-primary" aria-label={`Choose ${j.title}`} checked={on} onChange={(e) => setOn(e.target.checked)} />
        <div className="min-w-0 flex-1 text-sm">
          <p className="break-words text-base font-medium">{j.title}</p>
          <p className="text-muted-foreground">{[KIND[j.kind]?.name, cadence(j.at), j.repo, j.agent ? `with ${agentName(j.agent)}${j.model ? ` (${j.model})` : ''}` : ''].filter(Boolean).join(' · ')}</p>
          {j.next.length ? <p className="text-xs text-muted-foreground">Next: {j.next.map(onDay).join(', then ')}</p> : null}
          <p className="text-xs text-muted-foreground">{j.lastRun ? `Last ran ${when(j.lastRun)}` : 'Not run yet'}{j.from ? ` · made from ${j.from}` : ''}{s?.results[`job:${j.id}`]?.said ? ` · results go to ${s.results[`job:${j.id}`]!.said}` : ''}</p>
        </div>
        {state ? <Badge variant={state[1]}>{state[0]}</Badge> : null}
      </div>
      {j.newer ? <Notice tone="info"><span className="block">The ready-made job this came from has new wording.</span><details className="my-2"><summary className="cursor-pointer">Compare</summary><div className="mt-2 grid gap-2 text-xs @2xl:grid-cols-2"><div><p className="font-medium">Now</p><p className="whitespace-pre-wrap break-words">{j.task}</p></div><div><p className="font-medium">New</p><p className="whitespace-pre-wrap break-words">{j.newer}</p></div></div></details><Button size="sm" variant="outline" onClick={() => void perform(() => act('job-new-words', { id: j.id, seen: j.seen }), reload)}>Use the new wording</Button></Notice> : null}
      <div className="flex flex-wrap gap-1.5">
        {j.running ? null : <Button size="sm" variant="outline" onClick={() => set('run')}><Play />Run now</Button>}
        <EditJob j={j} d={d} models={models} onDone={reload} />
        {over ? null : j.paused ? <Button size="sm" variant="outline" onClick={() => set('resume')}><Clock />Resume</Button>
          : <FormAction action="job-set" extra={{ id: j.id, what: 'pause' }} label="Pause" size="sm" icon={Pause} title={`Pause ${j.title}?`} submit="Pause it" description="It does not run until you resume it." onDone={reload} fields={[{ name: 'until', label: 'Start again by itself on', kind: 'date' }]} />}
        <ResultPlaces of={`job:${j.id}`} name={j.title} s={s} onDone={again} />
        <Button size="sm" variant="ghost" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Less' : 'More'}</Button>
        {more ? <>
          <Button size="sm" variant="ghost" onClick={() => void perform(() => act('job-copy', { id: j.id }), reload)}><Copy />Copy</Button>
          {j.undo ? <Button size="sm" variant="ghost" onClick={() => void perform(() => act('job-undo', { id: j.id }), reload)}><Undo2 />Undo last change</Button> : null}
          {j.kind === 'other' || j.kind === 'command' ? null : <FormAction action="job-template-save" extra={{ id: j.id }} label="Save as template" size="sm" variant="ghost" icon={Save} title="Save it as a ready-made job" submit="Save" onDone={reload} fields={[
            { name: 'title', label: 'Name', required: true, value: j.title }, { name: 'gives', label: 'What people get from it', required: true, placeholder: 'A list of open invoices every Monday' },
            ...(j.kind === 'agent' || j.kind === 'briefing' ? [{ name: 'task', label: 'What it does', kind: 'area' as const, required: true, value: j.task, hint: ASK }] : []), audienceField(d, 'me'), lockField()]} />}
          <Button size="sm" variant="ghost" onClick={() => set('remove')}><Trash2 />Remove</Button>
        </> : null}
      </div>
    </li>
  );
}

function YourJobs({ d, s, models, reload, again, top }: { d: Book; s: MySettings | undefined; models: Models | undefined; reload: () => void; again: () => void; top?: ReactNode }) {
  const [picked, setPicked] = useState<string[]>([]), on = picked.filter((id) => d.jobs.some((j) => j.id === id)), all = (what: string) => void perform(() => act('job-set', { ids: on, what }), () => { setPicked([]); reload(); });
  const have = new Set(d.jobs.map((j) => j.from)), set = d.library.filter((t) => t.starter && t.yours && !have.has(t.title) && !d.missing[t.kind] && !(t.kind === 'agent' && d.repos.length) && t.questions.every((q) => q.optional || q.value));
  const starter = set.length && can('job-use-set') ? <FormAction action="job-use-set" confirm label="Add a starter set" icon={Sparkles} variant={d.jobs.length ? 'outline' : 'default'} title="Start with these" submit="Add them" onDone={reload} description="Chosen for your department. Each can be changed, paused or removed afterwards."
    fields={[{ name: 'names', label: 'Jobs', kind: 'checks', value: set.slice(0, 4).map((t) => t.name), options: set.map((t) => ({ value: t.name, label: `${t.title}: ${cadence(t.at)}` })) }]} /> : null;
  return <>
    {top}
    {d.spent && d.spent.usd > 0 ? <p className="text-sm text-muted-foreground">Your reports cost the company ${d.spent.usd.toFixed(2)} of ${d.spent.limit} this month.</p> : null}
    <Card className="overflow-hidden">{d.jobs.length ? <>
      <div className="flex flex-wrap items-center gap-2 border-b p-3">
        {on.length ? <><span className="text-sm">{on.length} chosen</span><Button size="sm" variant="outline" onClick={() => all('pause')}><Pause />Pause them</Button><Button size="sm" variant="outline" onClick={() => all('resume')}><Clock />Resume them</Button><Button size="sm" variant="ghost" onClick={() => all('remove')}><Trash2 />Remove them</Button></>
          : <><Button size="sm" onClick={() => navigate('/jobs?tab=templates')}><LayoutTemplate />Choose a template</Button><NewJob d={d} models={models} onDone={reload} />{starter}</>}
      </div>
      <Listed items={d.jobs} text={(j) => `${j.title} ${j.task} ${j.repo ?? ''}`} label="jobs" size={10} filter={{ label: 'Kind', of: (j) => KIND[j.kind]?.name ?? '' }}>{(shown) => <ul aria-label="Your jobs" className="divide-y">{shown.map((j) => <JobRow key={j.id} j={j} d={d} s={s} models={models} on={on.includes(j.id)} setOn={(v) => setPicked(v ? [...on, j.id] : on.filter((x) => x !== j.id))} reload={reload} again={again} />)}</ul>}</Listed>
    </> : <EmptyState icon={CalendarClock} title="Nothing is scheduled yet" action={<div className="flex flex-wrap justify-center gap-2">{starter}<Button variant={starter ? 'outline' : 'default'} onClick={() => navigate('/jobs?tab=templates')}><LayoutTemplate />Choose a template</Button><NewJob d={d} models={models} onDone={reload} /></div>}>A job does something for you at set times: a report every morning, or a coding agent's task at night.</EmptyState>}</Card>
  </>;
}

function Template({ t, d, models, reload }: { t: Ready; d: Book; models: Models | undefined; reload: () => void }) {
  const lacks = d.missing[t.kind], locked = t.locked ?? [], agent = t.kind === 'agent', asks = t.questions.filter((q) => !(q.kind === 'folder' && q.optional && !d.folders.length)).map((q) => questionField(q, d));
  const where = agent ? [...repoField(d), ...(d.agents.length > 1 ? withAgent(d, models).slice(0, 1) : [])] : [], runs = `Runs: ${cadence(t.at)}.`, names = t.departments.map((x) => d.departments.find((y) => y.id === x)?.name ?? x);
  return (
    <Card role="listitem" aria-label={t.title} className="flex flex-col gap-3 p-4">
      <div className="flex items-start gap-2"><h3 className="min-w-0 flex-1 break-words font-semibold">{t.title}</h3>{t.waiting ? <Badge variant="warning">Waits for a yes</Badge> : t.hidden ? <Badge>Hidden from others</Badge> : t.from === 'mine' ? <Badge variant="info">Yours</Badge> : t.from === 'company' ? <Badge variant="success">Your company's</Badge> : null}</div>
      <p className="text-sm text-muted-foreground">{t.gives}</p>
      <p className="text-xs text-muted-foreground">{[KIND[t.kind]?.name, cadence(t.at), names.join(', ') || 'Everyone'].join(' · ')}</p>
      <details className="text-sm"><summary className="cursor-pointer font-medium">See what you get</summary><div className="mt-2 grid gap-2">
        {t.sample.length ? <div className="rounded-lg border bg-muted/50 p-3 text-xs"><p className="mb-1 font-medium">Example</p>{t.sample.map((l) => <p key={l}>{l}</p>)}</div> : null}
        <p className="text-muted-foreground">{KIND[t.kind]?.does} {agent ? LEAVES[t.mode ?? 'report'] : ''}</p>
        {t.budget ? <p className="text-muted-foreground">{t.kind === 'briefing' ? 'A usual report costs a few cents.' : `It spends at most $${t.budget} on one run.`}</p> : null}
        {t.needs.includes('drive') ? <p className="text-muted-foreground">It is most useful with Google Drive connected.</p> : null}
        {t.needs.includes('github') ? <p className="text-muted-foreground">It is most useful where the work is in GitHub issues and pull requests.</p> : null}
        {t.task ? <details><summary className="cursor-pointer">The exact instruction</summary><p className="mt-1 whitespace-pre-wrap break-words text-xs text-muted-foreground">{t.task.replace(/\[\[|\]\]/g, '')}</p></details> : null}
      </div></details>
      <div className="mt-auto">
        {lacks ? <p className="text-xs text-muted-foreground">{lacks.why}</p> : <div className="flex flex-wrap gap-1.5">
          <FormAction action="job-use" confirm extra={{ template: t.name }} label="Use it" size="sm" variant="default" icon={Play} title={t.title} submit="Add it" onDone={reload} description={`${t.gives} ${runs} You can change everything later.`} fields={[...asks, ...where]} />
          <FormAction action="job-use" confirm extra={{ template: t.name }} label="Customize" size="sm" icon={Pencil} title={`Customize ${t.title}`} submit="Add it" onDone={reload} description={[lockedNote(locked), asks.length && !locked.includes('task') ? 'After you add it, Edit shows the whole instruction to change.' : ''].filter(Boolean).join(' ')} fields={[
            { name: 'title', label: 'Name', required: true, value: t.title }, ...asks, ...(!asks.length && t.task && !locked.includes('task') ? [{ name: 'task', label: 'What it does', kind: 'area' as const, required: true, value: t.task }] : []),
            ...(agent ? [...repoField(d), ...(locked.includes('mode') ? [] : [modeField(d, t.mode ?? 'report')])] : []), ...(locked.includes('at') ? [] : [timeField(d, t.at)]), missedField(), ...(t.budget && !locked.includes('budget') ? [limitField(t.kind, t.budget)] : []), ...(agent ? withAgent(d, models) : [])]} />
          {t.kind === 'briefing' || agent ? <FormAction action="job-try" confirm extra={{ template: t.name }} label="Try it once" size="sm" variant="ghost" icon={Sparkles} title={`Try ${t.title}`} submit="Run it now" onDone={reload} description="It runs now, once, and leaves only a report." fields={[...asks, ...where]} /> : null}
        </div>}
        {t.mayChange || (t.from === 'built-in' && d.mayHide) ? <div className="mt-2 flex flex-wrap gap-1.5 border-t pt-2">
          {t.waiting && t.mayShare ? <Button size="sm" variant="outline" onClick={() => void perform(() => act('job-template-share', { name: t.name }), reload)}><Share2 />Share it</Button> : null}
          {t.mayChange ? <>
            <FormAction action="job-template-save" extra={{ name: t.name, kind: t.kind }} label="Edit template" size="sm" variant="ghost" icon={Pencil} title={`Edit ${t.title}`} submit="Save" onDone={reload} description="Jobs made from it go on as they are; each is offered the new wording." fields={[
              { name: 'title', label: 'Name', required: true, value: t.title }, { name: 'gives', label: 'What people get from it', required: true, value: t.gives }, ...(t.task ? [{ name: 'task', label: 'What it does', kind: 'area' as const, required: true, value: t.task, hint: ASK }] : []),
              timeField(d, t.at), ...(t.budget ? [limitField(t.kind, t.budget)] : []), audienceField(d, t.audience ?? 'me'), lockField(locked)]} />
            <FormAction action="job-template-remove" confirm extra={{ name: t.name }} label="Remove template" size="sm" variant="ghost" icon={Trash2} title={`Remove ${t.title}?`} submit="Remove it" description="Jobs made from it go on." fields={[]} onDone={reload} />
          </> : <Button size="sm" variant="ghost" onClick={() => void perform(() => act('job-template-hide', { name: t.name, hide: !t.hidden }), reload)}>{t.hidden ? 'Show to everyone' : 'Hide from others'}</Button>}
        </div> : null}
      </div>
    </Card>
  );
}

function Templates({ d, models, reload }: { d: Book; models: Models | undefined; reload: () => void }) {
  const [who, setWho] = useState('yours'), used = d.departments.filter((x) => d.library.some((t) => t.departments.includes(x.id)));
  const list = useList(d.library.filter((t) => (who === 'all' ? true : who === 'yours' ? t.yours || t.from === 'mine' : who === 'own' ? t.from !== 'built-in' : t.departments.includes(who))), (t) => `${t.title} ${t.gives} ${t.departments.join(' ')} ${KIND[t.kind]?.name}`, { size: 12, filter: { label: 'Kind', of: (t: Ready) => KIND[t.kind]?.name ?? '' } });
  const lacks = [...new Map(list.shown.flatMap((t) => { const l = d.missing[t.kind]; return l ? [[l.why, l] as const] : []; })).values()];
  return <>
    <ListBar list={list} label="templates" loose filter={{ label: 'Kind', of: (t: Ready) => KIND[t.kind]?.name ?? '' }}>
      <NativeSelect aria-label="Who they are for" className="w-auto" value={who} onChange={(e) => { setWho(e.target.value); list.setPick(''); }}>
        <option value="yours">For you</option><option value="all">All of them</option><option value="own">Made here</option>{used.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
      </NativeSelect>
    </ListBar>
    {lacks.map((l) => <div key={l.why} className="mb-4"><Notice tone="info"><span className="block">{l.why} Then the templates that need it can be used.</span><Fix go={l.go} /></Notice></div>)}
    {list.shown.length ? <div role="list" aria-label="Templates" className="grid gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3">{list.shown.map((t) => <Template key={`${t.from} ${t.name}`} t={t} d={d} models={models} reload={reload} />)}</div>
      : <Card><EmptyState icon={LayoutTemplate} title="No template here" action={<Button variant="outline" onClick={() => { setWho('all'); list.setQ(''); }}>Show all</Button>}>{who === 'own' ? 'Save one of your jobs as a template, for you or for others.' : 'Try other words, or look at all of them.'}</EmptyState></Card>}
    <Pager list={list} label="templates" loose />
  </>;
}

function Done({ busy }: { busy: boolean }) {
  const data = useApi<{ runs: Run[] }>('job-runs'), { reload } = data;
  useEffect(() => { reload(); }, [busy, reload]);
  return <Loader loaded={data}>{(d) => <Card className="overflow-hidden">{d.runs.length ? <Listed items={d.runs} text={(r) => `${r.title} ${r.said.join(' ')}`} label="results" size={10} filter={{ label: 'Job', of: (r) => r.title }}>{(shown) => <ul className="divide-y">{shown.map((r) => (
    <li key={r.job + r.at} className="px-5 py-3"><details><summary className="flex cursor-pointer flex-wrap items-center gap-3"><span className="min-w-0 break-words font-medium">{r.title}</span><Badge variant={ENDED[r.outcome]?.tone ?? 'secondary'}>{ENDED[r.outcome]?.text ?? r.outcome}</Badge><span className="ml-auto text-xs text-muted-foreground">{when(r.at)} · {took(r.ms)}</span></summary>
      <div className="mt-2 max-h-[32rem] overflow-auto rounded-md border p-3 text-sm">{r.report && r.outcome === 'found' ? <Markdown text={r.said.join('\n')} /> : <pre className="whitespace-pre-wrap break-words font-mono text-xs">{r.said.join('\n') || 'It said nothing.'}</pre>}</div></details></li>))}</ul>}</Listed>
    : <EmptyState icon={Activity} title="No job has run yet">What each job did, and each report it wrote, is kept here.</EmptyState>}</Card>}</Loader>;
}

function Changed({ d, reload }: { d: Book; reload: () => void }) {
  return <Card className="overflow-hidden">{d.changes.length ? <Listed items={d.changes} text={(c) => `${c.title} ${c.what}`} label="changes" size={10}>{(shown) => <ul className="divide-y">{shown.map((c) => (
    <li key={`${c.job} ${c.at} ${c.what}`} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm"><div className="min-w-0 flex-1"><p className="break-words font-medium">{c.title}</p><p className="break-words text-muted-foreground">{c.what}</p></div><span className="text-xs text-muted-foreground">{when(c.at)}</span>
      {d.changes.find((x) => x.job === c.job) === c ? <Button size="sm" variant="outline" onClick={() => void perform(() => act('job-undo', { id: c.job }), reload)}><Undo2 />{c.back ? 'Bring it back' : 'Undo'}</Button> : null}</li>))}</ul>}</Listed>
    : <EmptyState icon={History} title="Nothing was changed yet">Each time a job is added, changed, paused or removed it is noted here, and the last change of each can be undone.</EmptyState>}</Card>;
}

export function JobBook({ top, more = [] }: { /** Above your jobs. */ top?: ReactNode; more?: readonly { id: string; label: string; show?: boolean; content: () => ReactNode }[] }) {
  const data = useApi<Book>('job-book'), { reload } = data, settings = useApi<MySettings>('my-settings'), s = settings.data, busy = data.data?.jobs.some((j) => j.running) === true;
  useEffect(() => { if (!busy) return; const t = setInterval(reload, 5000); return () => clearInterval(t); }, [busy, reload]);
  return <Loader loaded={data}>{(d) => <PageTabs label="Scheduled jobs" tabs={[
    { id: 'yours', label: 'Your jobs', content: () => <YourJobs d={d} s={s} models={s?.models} reload={reload} again={settings.reload} top={top} /> },
    { id: 'templates', label: 'Templates', content: () => <Templates d={d} models={s?.models} reload={reload} /> },
    { id: 'history', label: 'What they did', content: () => <Done busy={busy} /> },
    { id: 'changes', label: 'Changes', content: () => <Changed d={d} reload={reload} /> },
    ...more,
  ]} />}</Loader>;
}
