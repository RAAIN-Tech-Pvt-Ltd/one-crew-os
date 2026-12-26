// Setup as a form: the parts on the left with where each stands, one plain question on the right. The questions and what
// they do live in the core and are the ones the terminal asks, so a setup begun in one can be carried on in the other.
import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, Building2, Check, Circle, CircleAlert, CircleDot, FolderCode, ListChecks, LoaderCircle, Minus, Play, Sparkles, X } from 'lucide-react';
import { toast } from 'sonner';
import { act, can, get } from '../api.ts';
import { Badge, type Tone } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { Input } from '../components/ui/input.tsx';
import { CompanyRecords } from '../components/CompanyRecords.tsx';
import { LoadingState, Notice, PageHeader } from '../components/app.tsx';
import { navigate } from '../router.ts';

type State = 'done' | 'set' | 'skipped' | 'left' | 'now' | 'later';
interface Choice { value: string; label: string; note?: string }
interface Form { label: string; help?: string; kind: 'choice' | 'checks' | 'yesno' | 'text' | 'names'; options?: Choice[]; value?: string; none?: string; skip?: { value: string; label: string }; review?: { step?: number; label: string; value: string }[] }
interface Question { seq: number; key: string; text: string; kind: 'choice' | 'yesno' | 'text'; options?: { value: string; label: string }[]; fallback?: string; form?: Form; problem?: string }
export interface Part { title: string; state: State; note?: string; command?: string; page?: { path: string; label: string } }
type Scope = 'repository' | 'company-os' | 'company';
interface View { status: 'idle' | 'running' | 'waiting' | 'done' | 'cancelled' | 'failed'; lines: string[]; question?: Question; parts?: Part[]; why?: string; saves?: 'each' | 'end'; offers?: Scope[]; isSetUp?: boolean; root?: string; error?: string }

const STATES: Record<State, { word: string; tone: Tone; icon: typeof Check }> = {
  done: { word: 'Done', tone: 'success', icon: Check }, set: { word: 'Done', tone: 'success', icon: Check }, now: { word: 'Now', tone: 'info', icon: CircleDot },
  left: { word: 'To do', tone: 'warning', icon: CircleAlert }, skipped: { word: 'Skipped', tone: 'secondary', icon: Minus }, later: { word: 'Later', tone: 'secondary', icon: Circle },
};
const isDone = (p: Part): boolean => p.state === 'done' || p.state === 'set';

/** A question without a form of its own, in the words of its prompt less how a terminal takes the answer. */
export const asked = (q: Question): string => (q.kind === 'choice' && /^\s*type a number/i.test(q.text) ? 'Choose one' : q.text.replace(/\s*\((?:y\/n, )?Enter[^()]*\)\s*:?\s*$/, '').trim());
const formOf = (q: Question): Form => q.form ?? { label: asked(q), kind: q.kind, ...(q.options ? { options: q.options } : {}), ...(q.fallback ? { value: q.fallback } : {}) };

const Rows = ({ rows, onChange }: { rows: NonNullable<Form['review']>; onChange: (step: number) => void }) => (
  <dl className="divide-y rounded-lg border text-sm">{rows.map((r, i) => (
    <div key={i} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2">
      <dt className="w-32 shrink-0 text-muted-foreground first-letter:uppercase">{r.label}</dt>
      <dd className="min-w-0 flex-1 whitespace-pre-wrap break-words">{r.value}</dd>
      {r.step ? <Button type="button" size="sm" variant="ghost" onClick={() => onChange(r.step!)}>Change<span className="sr-only"> {r.label}</span></Button> : null}
    </div>))}</dl>
);

function Ask({ q, busy, back, answer }: { q: Question; busy: boolean; back: boolean; answer: (a: string) => void }) {
  const f = formOf(q), options = f.options ?? [];
  const [text, setText] = useState(f.kind === 'text' ? f.value ?? '' : '');
  const [on, setOn] = useState<string[]>(f.kind === 'checks' ? (f.value ?? '').split(',').filter(Boolean) : []);
  const [names, setNames] = useState<Record<string, string>>({});
  const [find, setFind] = useState('');
  // A radio's empty value is a real choice, such as "Save", so nothing chosen is kept apart from it.
  const [pick, setPick] = useState<string | undefined>(options.find((o) => o.value === (f.value ?? ''))?.value);
  const direct = f.kind === 'choice' && f.review !== undefined;
  const send = () => {
    if (f.kind === 'choice') answer(pick ?? '');
    else if (f.kind === 'checks') answer(on.length ? on.join(',') : f.none ?? '');
    else if (f.kind === 'names') answer(options.filter((o) => names[o.value] !== undefined && names[o.value] !== o.note).map((o) => `${o.value}=${names[o.value]!.trim().replace(/[\s,]+/g, '-')}`).join(' '));
    else answer(text);
  };
  const legend = <legend className="mb-1 text-base font-semibold">{marked(f.label)}</legend>;
  const help = f.help ? <p id="setup-help" className="mb-3 break-words text-sm text-muted-foreground">{marked(f.help)}</p> : null;
  let control: ReactNode;
  if (f.kind === 'yesno') {
    control = <fieldset aria-describedby="setup-help">{legend}{help}<div className="flex gap-2">
      <Button type="button" disabled={busy} variant={f.value === 'y' ? 'default' : 'outline'} onClick={() => answer('y')}>Yes</Button>
      <Button type="button" disabled={busy} variant={f.value === 'n' ? 'default' : 'outline'} onClick={() => answer('n')}>No</Button></div></fieldset>;
  } else if (direct) {
    control = <fieldset className="grid gap-3">{legend}{help}<Rows rows={f.review!} onChange={(n) => answer(String(n))} /><div className="flex flex-wrap gap-2">{options.map((o, i) => (
      <Button key={o.value} type="button" disabled={busy} variant={i === 0 ? 'default' : 'outline'} onClick={() => answer(o.value)}>{o.label}</Button>))}</div></fieldset>;
  } else if (f.kind === 'choice' || f.kind === 'checks') {
    const many = f.kind === 'checks';
    const shown = options.filter((o) => !find || `${o.label} ${o.note ?? ''}`.toLowerCase().includes(find.toLowerCase()));
    control = <fieldset aria-describedby="setup-help">{legend}{help}
      {options.length > 10 ? <Input type="search" className="mb-2" placeholder="Search" aria-label="Search the choices" value={find} onChange={(e) => setFind(e.target.value)} /> : null}
      <div className="relative grid max-h-96 gap-2 overflow-y-auto p-0.5">{shown.map((o) => {
        const checked = many ? on.includes(o.value) : pick === o.value;
        return <label key={o.value} className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-sm ${checked ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'}`}>
          <input type={many ? 'checkbox' : 'radio'} name={`setup-${q.seq}`} className="mt-0.5 size-4 shrink-0 accent-primary" checked={checked} onChange={(e) => (many ? setOn(e.target.checked ? [...on, o.value] : on.filter((x) => x !== o.value)) : setPick(o.value))} />
          <span className="min-w-0"><span className="block break-words font-medium">{o.label}</span>{o.note ? <span className="block break-words text-xs text-muted-foreground">{o.note}</span> : null}</span></label>;
      })}</div></fieldset>;
  } else if (f.kind === 'names') {
    control = <fieldset aria-describedby="setup-help">{legend}{help}<div className="grid gap-2">{options.map((o) => (
      <label key={o.value} className="grid items-center gap-1 text-sm @2xl:grid-cols-2 @2xl:gap-3"><span className="min-w-0 break-words font-medium">{o.label}</span><Input value={names[o.value] ?? o.note ?? ''} onChange={(e) => setNames({ ...names, [o.value]: e.target.value })} autoComplete="off" spellCheck={false} /></label>))}</div></fieldset>;
  } else control = <div><label htmlFor="setup-answer" className="mb-1 block text-base font-semibold">{marked(f.label)}</label>{help}<Input id="setup-answer" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" autoFocus {...(f.help ? { 'aria-describedby': 'setup-help' } : {})} /></div>;
  const waits = f.kind === 'choice' ? pick === undefined : f.kind === 'text' ? !text.trim() && (Boolean(f.skip) || Boolean(f.value)) : false;
  return (
    <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (!busy && !waits) send(); }}>
      {q.problem ? <p role="alert" className="break-words rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{q.problem}</p> : null}
      {control}
      <div className="flex flex-wrap gap-2">
        {back ? <Button type="button" variant="ghost" disabled={busy} onClick={() => answer('back')}><ArrowLeft />Back</Button> : null}
        {f.kind === 'yesno' || direct ? null : <Button type="submit" disabled={busy || waits}>{busy ? <LoaderCircle className="animate-spin" /> : null}Continue</Button>}
        {f.skip ? <Button type="button" variant="outline" disabled={busy} onClick={() => answer(f.skip!.value)}>{f.skip.label}</Button> : null}
      </div>
    </form>
  );
}

/** `Skipped` is said of a run; when nothing runs, a part that is not done is simply still to do. */
const standing = (parts: Part[]): Part[] => parts.map((p) => (p.state === 'skipped' ? { ...p, state: 'left' } : p));

function PartList({ parts, action }: { parts: Part[]; action?: (p: Part, n: number) => ReactNode }) {
  return <ol className="divide-y rounded-lg border">{parts.map((p, i) => {
    const s = STATES[p.state], Icon = s.icon;
    return (
      <li key={p.title} aria-current={p.state === 'now' ? 'step' : undefined} className={`flex flex-wrap items-start gap-3 px-3 py-3 text-sm ${p.state === 'now' ? 'bg-primary/5' : ''}`}>
        <Icon className={`mt-0.5 size-4 shrink-0 ${isDone(p) ? 'text-success' : p.state === 'left' ? 'text-warning' : p.state === 'now' ? 'text-primary' : 'text-muted-foreground'}`} aria-hidden />
        <div className="min-w-0 flex-1"><p className="font-medium">{i + 1}. {p.title}</p>{p.note ? <p className="break-words text-xs text-muted-foreground first-letter:uppercase">{p.note}</p> : null}</div>
        <Badge variant={s.tone}>{s.word}</Badge>
        {action?.(p, i + 1)}
      </li>);
  })}</ol>;
}

/** A command that a question names in backticks, set as code. */
const marked = (text: string): ReactNode => text.split('`').map((s, i) => (i % 2 ? <code key={i} className="rounded bg-muted px-1 font-mono text-[0.9em]">{s}</code> : s));

const OFFERS: Record<Exclude<Scope, 'company-os'>, { icon: typeof Play; title: string; about: string; label: string }> = {
  repository: { icon: FolderCode, title: 'This repository', about: 'Three short steps: your coding agent, a few rules for it, and a last look before anything is saved.', label: 'Set up this repository' },
  company: { icon: ListChecks, title: 'Everything on this computer', about: 'All eleven steps: folders, projects, what starts by itself, tests, assistants, rules, the to-do list and the company.', label: 'Go through every step' },
};

export function SetupPage() {
  const [view, setView] = useState<View | undefined>();
  const [parts, setParts] = useState<Part[] | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  useEffect(() => { get<View>('setup').then(setView, (e: Error) => setError(e.message)); }, []);
  // Setup is working between questions (it looks things up): read again until it asks or ends.
  useEffect(() => {
    if (view?.status !== 'running') return;
    const t = setInterval(() => { get<View>('setup').then(setView, () => undefined); }, 1000);
    return () => clearInterval(t);
  }, [view?.status]);
  const active = view?.status === 'running' || view?.status === 'waiting';
  useEffect(() => {
    if (!view || active) return;
    get<{ parts: Part[] }>('setup-parts').then((r) => setParts(standing(r.parts)), (e: Error) => { setParts([]); toast.error('Where the company stands could not be read', { description: e.message }); });
  }, [view === undefined, active]);

  const send = async (name: string, body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const next = await act<View | undefined>(name, body);
      setView(next?.status ? next : await get<View>('setup'));
    } catch (e) { toast.error('Not done', { description: (e as Error).message }); } finally { setBusy(false); }
  };

  if (error) return <Notice>{error}</Notice>;
  if (!view) return <LoadingState />;
  const q = view.question, now = view.parts?.find((p) => p.state === 'now'), each = view.saves === 'each';
  const details = view.lines.length ? <details className="text-sm"><summary className="cursor-pointer text-muted-foreground">What setup said so far</summary><pre aria-label="Setup so far" tabIndex={0} className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-lg border bg-muted/50 p-3 font-mono text-xs leading-relaxed">{view.lines.join('\n').trim()}</pre></details> : null;

  if (active) {
    return (
      <>
        <PageHeader icon={Sparkles} title="Setup" description={each ? 'Each part is saved as soon as it is done. You can stop at any time and come back.' : 'Nothing is saved until the last step. Your answers are kept if you stop.'}
          actions={<Button variant="outline" disabled={busy} onClick={() => void send('setup-cancel', {})}><X />{each ? 'Finish later' : 'Leave setup'}</Button>} />
        <div className="grid items-start gap-6 @4xl:grid-cols-[minmax(0,20rem)_1fr]">
          {view.parts?.length ? <div className="order-2 @4xl:order-1"><PartList parts={view.parts} /></div> : null}
          <div className="order-1 grid gap-4 @4xl:order-2">
            <Card>
              {now ? <CardHeader><CardDescription>Step {view.parts!.indexOf(now) + 1} of {view.parts!.length}</CardDescription><CardTitle>{now.title}</CardTitle>{view.why ? <CardDescription>{view.why}</CardDescription> : null}</CardHeader> : null}
              <CardContent className="pt-4">{q ? <Ask key={q.seq} q={q} busy={busy} back={!each && q.key !== 'resume' && view.lines.some((l) => l.startsWith('› '))} answer={(a) => void send('setup-answer', { answer: a, seq: q.seq })} />
                : <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderCircle className="size-4 animate-spin" aria-hidden />Working on it. Reading GitHub can take a minute.</p>}</CardContent>
            </Card>
            {details}
          </div>
        </div>
      </>
    );
  }

  const offers = view.offers ?? ['repository', 'company-os', 'company'];
  const open = parts?.filter((p) => !isDone(p)) ?? [];
  const next = open[0];
  // A person who starts here has a repository before a company, so the repository comes first until it is set up.
  const first = view.isSetUp === false;
  const start = (scope: Scope, part?: number) => void send('setup-start', { scope, ...(part ? { part } : {}) });
  return (
    <>
      <PageHeader icon={Sparkles} title="Setup" description="See what is set up and what is left. You can change any of it later." />
      <div className="grid gap-6">
        {view.status === 'failed' ? <Notice>Setup stopped: {view.error}. What was saved before is kept.</Notice> : null}
        {view.status === 'cancelled' ? <Notice tone="info">{each ? 'You left setup. The parts that are done are kept.' : 'You left setup. Nothing was saved, and your answers are kept for next time.'}</Notice> : null}
        {view.status === 'done' ? <Notice tone="info">Saved.{view.root && !each ? ` ${view.root} is ready.` : ''}</Notice> : null}
        {view.status === 'done' && !each && can('role') ? <Card><CardHeader><CardTitle>What you can do now</CardTitle><CardDescription>Your repository is ready to work in. The company below is for a team, and it can wait.</CardDescription></CardHeader>
          <CardContent className="flex flex-wrap gap-2 pt-3"><Button onClick={() => navigate('/agents')}>Work with a coding agent</Button><Button variant="outline" onClick={() => navigate('/projects')}>Start your app</Button><Button variant="outline" onClick={() => navigate('/work')}>Add a task</Button><Button variant="outline" onClick={() => navigate('/roles')}>Choose assistants</Button></CardContent></Card> : null}
        <CompanyRecords />
        <Card className={first ? 'order-last' : undefined}>
          <CardHeader className={parts?.length ? undefined : 'pb-5'}><div className="flex flex-wrap items-start gap-3"><Building2 className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
            <div className="min-w-48 flex-1"><CardTitle>Your company</CardTitle><CardDescription>{!parts ? 'Reading where each part stands…' : open.length ? `${parts.length - open.length} of ${parts.length} parts are done. Next: ${next!.title}.` : 'Every part is done.'}</CardDescription></div>
            {can('setup-start') && parts?.length ? <Button disabled={busy} variant={open.length && !first && !(view.status === 'done' && !each) ? 'default' : 'outline'} onClick={() => start('company-os')}>{busy ? <LoaderCircle className="animate-spin" /> : <Play />}{open.length === parts.length ? 'Start' : open.length ? 'Continue' : 'Go through it again'}</Button> : null}</div></CardHeader>
          {parts?.length ? <CardContent className="pt-3"><PartList parts={parts} action={(p, n) => <div className="flex w-full flex-wrap gap-2 pl-7 @2xl:w-auto @2xl:pl-0">
            {p.page ? <Button size="sm" variant="outline" onClick={() => navigate(p.page!.path)}>{p.page.label}</Button> : null}
            {!isDone(p) && can('setup-start') && !(p.page?.path === '/server') ? <Button size="sm" variant="outline" disabled={busy} aria-label={`Set up ${p.title}`} onClick={() => start('company-os', n)}>Set up</Button> : null}</div>} /></CardContent> : null}
        </Card>
        {can('setup-start') ? <div className="grid gap-6 @3xl:grid-cols-2">{offers.filter((o): o is keyof typeof OFFERS => o !== 'company-os').map((o) => {
          const { icon: Icon, title, about, label } = OFFERS[o];
          return <Card key={o}><CardHeader><div className="flex gap-3"><Icon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden /><div><CardTitle>{title}</CardTitle><CardDescription>{about}</CardDescription></div></div></CardHeader><CardContent className="pt-3"><Button variant={first && o === 'repository' ? 'default' : 'outline'} disabled={busy} onClick={() => start(o)}><Play />{label}</Button></CardContent></Card>;
        })}</div> : null}
        {details}
      </div>
    </>
  );
}
