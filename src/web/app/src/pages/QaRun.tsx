// One QA run: the screen as it happens beside the steps, and afterwards the evidence of each case.
import { useEffect, useState } from 'react';
import { Check, ChevronLeft, Circle, Eye, LoaderCircle, Pause, Play, Square, X } from 'lucide-react';
import { act, useApi } from '../api.ts';
import { setQuery, useLocation } from '../router.ts';
import { cn } from '../lib/utils.ts';
import { Badge, type Tone } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card } from '../components/ui/card.tsx';
import { Loader, Notice, Section, perform } from '../components/app.tsx';

interface Evidence { file: string; sha256: string; bytes: number; kind: string; step?: number }
interface Step { n: number; text: string; state: string; saw?: string; vision?: boolean }
export interface QaCaseRun { id: string; name: string; target: string; state: string; reason?: string; how?: string; steps: Step[]; expect: { text: string; met?: boolean; saw?: string }[]; checks: { kind: string; text: string; met?: boolean; saw?: string }[]; refused?: string[]; evidence: Evidence[]; notes: string[] }
interface Data { run: { id: string; what: string; state: string; startedAt: number; cases: QaCaseRun[] }; paused: boolean; summary: string }

export const CASE_STATES: Record<string, { name: string; tone: Tone }> = { waiting: { name: 'Waiting', tone: 'secondary' }, running: { name: 'Running', tone: 'info' }, passed: { name: 'Passed', tone: 'success' }, failed: { name: 'Failed', tone: 'destructive' }, blocked: { name: 'Could not run', tone: 'warning' }, stopped: { name: 'Stopped', tone: 'secondary' } };
const fileUrl = (run: string, e: Evidence): string => `/api/qa-file/${run}/${e.file.split('/').map(encodeURIComponent).join('/')}`;

function Sign({ met, running }: { met?: boolean; running?: boolean }) {
  const [Icon, name, cls] = running ? [LoaderCircle, 'running', 'animate-spin text-info motion-reduce:animate-none'] as const : met === undefined ? [Circle, 'not yet', 'text-muted-foreground'] as const : met ? [Check, 'yes', 'text-success'] as const : [X, 'no', 'text-destructive'] as const;
  return <Icon className={cn('mt-0.5 size-4 shrink-0', cls)} aria-label={name} />;
}
const Row = ({ met, running, title, saw, children }: { met?: boolean; running?: boolean; title: string; saw?: string; children?: React.ReactNode }) => <li className="flex gap-3"><Sign {...(met === undefined ? {} : { met })} running={running === true} /><div className="grid min-w-0 gap-0.5"><span className="leading-snug">{title}</span>{saw ? <span className="break-words text-sm text-muted-foreground">{saw}</span> : null}{children}</div></li>;

function CaseView({ run, c, live }: { run: string; c: QaCaseRun; live: boolean }) {
  const shots = c.evidence.filter((e) => e.kind === 'screenshot'), video = c.evidence.find((e) => e.kind === 'video');
  const [step, setStep] = useState<number | null>(null);
  const shot = shots.find((e) => e.step === step) ?? shots.at(-1);
  const next = c.steps.find((s) => s.state === 'running') ?? c.steps.find((s) => s.state === 'waiting');
  const files = c.evidence.filter((e) => !['screenshot', 'video', 'trace'].includes(e.kind));
  return (
    <div className="grid gap-4 @5xl:grid-cols-[minmax(0,3fr)_minmax(300px,2fr)] @5xl:items-start">
      <Card className="overflow-hidden">
        <div className="flex items-center gap-2 border-b px-4 py-2 text-sm text-muted-foreground">{live ? <><Eye className="size-4" aria-hidden />Live, as it happens</> : shot ? `After step ${shot.step}` : 'No picture was kept'}</div>
        {live ? <img src={`/api/qa-live?run=${encodeURIComponent(run)}&case=${encodeURIComponent(c.id)}`} alt={`The screen of ${c.name}, live`} className="block min-h-48 w-full bg-muted/40 object-contain" />
          : shot ? <img src={fileUrl(run, shot)} alt={`The screen after step ${shot.step}`} className="block w-full bg-muted/40 object-contain" /> : null}
        {!live && video ? <div className="border-t p-3"><video controls preload="metadata" className="w-full rounded-md" src={fileUrl(run, video)} aria-label={`Video of ${c.name}`} /></div> : null}
      </Card>
      <Card className="grid gap-5 p-5">
        <div className="grid gap-2"><div className="flex flex-wrap items-center gap-2"><Badge variant={CASE_STATES[c.state]?.tone ?? 'secondary'}>{CASE_STATES[c.state]?.name ?? c.state}</Badge>{c.how === 'script' ? <Badge>From its script</Badge> : null}<span className="text-sm text-muted-foreground">{c.target}</span></div><h2 className="font-semibold leading-snug">{c.name}</h2>{c.reason ? <p className={cn('text-sm', c.state === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>{c.reason}</p> : null}</div>
        <Section title="Steps"><ol className="grid gap-3" aria-label="Steps">{c.steps.map((s) => (
          <Row key={s.n} running={live && s === next} title={s.text} {...(s.saw ? { saw: s.saw } : {})} {...(s.state === 'done' ? { met: true } : s.state === 'failed' ? { met: false } : {})}>
            {s.vision ? <span className="text-xs text-muted-foreground">Done from pictures of the screen</span> : null}
            {!live && shots.some((e) => e.step === s.n) ? <button type="button" className="w-fit text-xs underline underline-offset-4" aria-pressed={shot?.step === s.n} onClick={() => setStep(s.n)}>Show the screen after step {s.n}</button> : null}
          </Row>))}</ol></Section>
        <Section title="Expected"><ul className="grid gap-3" aria-label="Expected">{c.checks.map((k, i) => <Row key={`c${i}`} title={`${k.kind}: ${k.text}`} {...(k.met === undefined ? {} : { met: k.met })} {...(k.saw && !k.met ? { saw: k.saw } : {})} />)}{c.expect.map((e, i) => <Row key={i} title={e.text} {...(e.met === undefined ? {} : { met: e.met })} {...(e.saw ? { saw: e.saw } : {})} />)}</ul></Section>
        {c.refused?.length ? <Notice>Its pages asked for {c.refused.join(', ')}, which a test may not open.</Notice> : null}
        {c.notes.length ? <ul className="grid gap-1 text-sm text-muted-foreground">{c.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
        {files.length || c.evidence.some((e) => e.kind === 'trace') ? <Section title="Evidence"><ul className="grid gap-1.5 text-sm" aria-label="Evidence">{files.map((e) => <li key={e.file} className="flex flex-wrap items-baseline gap-x-2"><a className="underline underline-offset-4" href={fileUrl(run, e)} target="_blank" rel="noreferrer">{e.file.split('/').at(-1)}</a><code className="text-xs text-muted-foreground" title={e.sha256}>{e.sha256.slice(0, 12)}</code></li>)}</ul>{c.evidence.some((e) => e.kind === 'trace') ? <Button variant="outline" className="w-fit" onClick={() => void perform(() => act('qa-trace', { id: run, case: c.id }))}><Eye />Open the trace</Button> : null}</Section> : null}
      </Card>
    </div>
  );
}

export function QaRunView({ id }: { id: string }) {
  const data = useApi<Data>(`qa-run?id=${encodeURIComponent(id)}`);
  const { query } = useLocation();
  const running = data.data?.run.state === 'running', { reload } = data;
  useEffect(() => { if (!running) return; const t = setInterval(reload, 1000); return () => clearInterval(t); }, [running, reload]);
  return (
    <div className="grid gap-4">
      <Button variant="ghost" size="sm" className="w-fit" onClick={() => { setQuery('case', ''); setQuery('view', 'runs'); setQuery('run', ''); }}><ChevronLeft />All runs</Button>
      <Loader loaded={data}>{(d) => {
        const c = d.run.cases.find((x) => x.id === query.get('case')) ?? d.run.cases.find((x) => x.state === 'running') ?? d.run.cases.find((x) => x.state === 'failed') ?? d.run.cases[0]!;
        const word = (name: string) => void perform(() => act(name, { id }), reload);
        return (
          <>
            <Card className="flex flex-wrap items-center gap-2 p-4"><h1 className="mr-auto font-medium">{d.run.what}: <span role="status">{running ? (d.paused ? 'paused' : 'running') : d.summary}</span></h1>
              {running ? <>{d.paused ? <Button size="sm" onClick={() => word('qa-go')}><Play />Go on</Button> : <Button size="sm" variant="outline" onClick={() => word('qa-pause')}><Pause />Pause</Button>}<Button size="sm" variant="destructive" onClick={() => word('qa-stop')}><Square />Stop</Button></> : null}</Card>
            {d.run.cases.length > 1 ? <nav aria-label="Cases" className="flex flex-wrap gap-2">{d.run.cases.map((x) => <Button key={x.id} size="sm" variant={x === c ? 'secondary' : 'ghost'} aria-current={x === c} onClick={() => setQuery('case', x.id)}><Badge variant={CASE_STATES[x.state]?.tone ?? 'secondary'}>{CASE_STATES[x.state]?.name}</Badge>{x.id}</Button>)}</nav> : null}
            <CaseView key={c.id} run={id} c={c} live={running && c.state === 'running'} />
          </>);
      }}</Loader>
    </div>
  );
}
