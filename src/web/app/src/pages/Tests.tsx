// The repository's own tests: what your change reaches, a run of those or of all, and what the history says needs you.
import { useEffect, useState } from 'react';
import { CircleCheck, CircleX, FlaskConical, ListChecks, LoaderCircle, Play, Square } from 'lucide-react';
import { act, get, useApi, when } from '../api.ts';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { EmptyState, Loader, Notice, Section, StatCard, Stats, perform } from '../components/app.tsx';
import { Listed } from '../components/list.tsx';

interface SuiteLine { id: string; status: string; why: string; ms: number; counts: { passed: number; failed: number; skipped: number } | null; failed: string[]; tail: string[] }
interface Run { at: number; selection: string; ok: boolean; gaps: string[]; suites: SuiteLine[] }
interface Report { suites: { id: string; medianMs: number; wasMs: number | null; growing: boolean }[]; files: { ran: number; reused: number }; flaky: { file: string; flakes: number; runs: number }[]; failing: string[]; gaps: string[] }
interface Data { running: { selection: string; since: number } | null; problem: string; runs: Run[]; report: Report; suites: { id: string }[] }
interface Choice { estimateMs: number | null; notes: string[]; suites: { id: string; files: string[] | null; held: number }[] }

const SELECTED: Record<string, string> = { changed: 'What the change reaches', all: 'Every test', unit: 'Unit tests', integration: 'Integration tests', e2e: 'End-to-end tests' };
const secs = (ms: number): string => (ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

function RunLine({ r }: { r: Run }) {
  const n = r.suites.reduce((a, s) => ({ passed: a.passed + (s.counts?.passed ?? 0), failed: a.failed + (s.counts?.failed ?? 0) }), { passed: 0, failed: 0 });
  const said = (s: SuiteLine) => (s.status === 'flaky' ? 'is flaky' : s.failed.length ? `failed: ${s.failed.slice(0, 3).join(', ')}${s.failed.length > 3 ? ` and ${s.failed.length - 3} more` : ''}` : 'failed');
  return (
    <li className="grid gap-2 p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {r.ok ? <CircleCheck className="size-5 text-success" aria-hidden /> : <CircleX className="size-5 text-destructive" aria-hidden />}
        <span className="font-medium">{SELECTED[r.selection] ?? r.selection}</span>
        <span className="text-sm text-muted-foreground">{r.ok ? 'Passed' : 'Failed'}: {n.passed} passed, {n.failed} failed, in {secs(r.suites.reduce((a, s) => a + s.ms, 0))}</span>
        <span className="text-sm text-muted-foreground sm:ml-auto">{when(r.at)}</span>
      </div>
      {r.suites.filter((s) => s.status === 'fail' || s.status === 'flaky').map((s) => (
        <details key={s.id} className="rounded-lg border px-3 py-2 text-sm"><summary className="cursor-pointer break-words"><span className="font-mono">{s.id}</span> {said(s)}</summary>
          <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-md bg-[#0b0f14] p-3 font-mono text-xs text-[#d6dde6]">{s.tail.join('\n') || s.why}</pre></details>))}
      {r.gaps.length ? <p className="break-words text-sm text-warning">Failed though the change does not reach it: {r.gaps.join(', ')}</p> : null}
    </li>
  );
}

function Chosen({ c }: { c: Choice }) {
  return (
    <Section title={c.estimateMs === null ? 'What would run' : `What would run, about ${secs(c.estimateMs)}`}>
      <ul className="grid gap-1 text-sm">
        {c.suites.map((s) => <li key={s.id}><details><summary className="cursor-pointer"><span className="font-mono">{s.id}</span>: {s.files ? `${s.files.length} test file${s.files.length === 1 ? '' : 's'}${s.held ? `, ${s.held} reused` : ''}` : 'the whole suite'}</summary>
          {s.files?.length ? <ul className="ml-4 mt-1 max-h-60 overflow-auto font-mono text-xs text-muted-foreground">{s.files.map((f) => <li key={f}>{f}</li>)}</ul> : null}</details></li>)}
        {c.suites.length ? null : <li className="text-muted-foreground">Nothing: no test reaches what changed.</li>}
      </ul>
      <ul className="mt-2 grid gap-1 break-words text-xs text-muted-foreground">{c.notes.map((n) => <li key={n}>{n}</li>)}</ul>
    </Section>
  );
}

function NeedsALook({ r }: { r: Report }) {
  const items = [
    ...r.failing.map((f) => ({ kind: 'Failing', text: f })), ...r.flaky.map((f) => ({ kind: 'Flaky', text: `${f.file}: ${f.flakes} of ${f.runs} runs` })),
    ...r.gaps.map((f) => ({ kind: 'Missed by the choice', text: f })), ...r.suites.filter((s) => s.growing).map((s) => ({ kind: 'Slower', text: `${s.id}: ${secs(s.medianMs)}, was ${secs(s.wasMs!)}` })),
  ];
  if (!items.length) return null;
  return (
    <Card><CardHeader><CardTitle>Needs a look</CardTitle><CardDescription>Fix a slow or flaky test at its cause. None is removed or skipped for you.</CardDescription></CardHeader>
      <CardContent className="pt-3"><Listed items={items} text={(x) => `${x.kind} ${x.text}`} label="tests" size={10} filter={{ label: 'Why', of: (x) => x.kind }} loose>{(shown) => (
        <ul className="divide-y rounded-lg border text-sm">{shown.map((x) => <li key={x.kind + x.text} className="flex flex-wrap items-center gap-3 px-3 py-2"><Badge variant={x.kind === 'Failing' ? 'destructive' : 'warning'}>{x.kind}</Badge><span className="min-w-0 break-all font-mono text-xs">{x.text}</span></li>)}</ul>)}</Listed></CardContent></Card>
  );
}

export function RepositoryTests() {
  const data = useApi<Data>('tests'), { reload } = data;
  const [choice, setChoice] = useState<{ reading?: boolean; problem?: string; c?: Choice }>({});
  const running = data.data?.running;
  useEffect(() => { if (!running) return; const t = setInterval(reload, 2000); return () => clearInterval(t); }, [running, reload]);
  const run = (selection: string) => void perform(() => act('tests-run', { selection }), reload);
  const look = async () => { setChoice({ reading: true }); try { setChoice({ c: await get<Choice>('tests-select') }); } catch (e) { setChoice({ problem: (e as Error).message }); } };
  return <Loader loaded={data}>{(d) => {
    if (!d.suites.length) return <Card><EmptyState icon={FlaskConical} title="No tests found in this workspace">OneCrew finds the tests your projects declare, such as a test script in package.json, pytest, go test or flutter test.</EmptyState></Card>;
    const files = d.report.files.ran + d.report.files.reused;
    return (
      <div className="grid gap-6">
        <Card><CardHeader><CardTitle>Run the tests your change reaches</CardTitle><CardDescription>OneCrew follows imports from what you changed, runs only the tests that reach it, and leaves out those that passed on the same code.</CardDescription></CardHeader>
          <CardContent className="grid gap-4 pt-3">
            <div className="flex flex-wrap items-center gap-2">{running
              ? <><span className="flex items-center gap-2 text-sm" role="status"><LoaderCircle className="size-4 animate-spin" aria-hidden />{SELECTED[running.selection]}: running since {when(running.since)}</span><Button variant="outline" size="sm" onClick={() => void perform(() => act('tests-stop', {}), reload)}><Square />Stop</Button></>
              : <><Button onClick={() => run('changed')}><Play />Run them</Button><Button variant="outline" disabled={choice.reading} onClick={() => void look()}><ListChecks />{choice.reading ? 'Choosing…' : 'Show which'}</Button><Button variant="ghost" onClick={() => run('all')}>Run every test</Button></>}</div>
            {d.problem ? <Notice>{d.problem}</Notice> : null}
            {choice.problem ? <Notice>{choice.problem}</Notice> : null}
            {choice.c ? <Chosen c={choice.c} /> : null}
          </CardContent></Card>
        <Stats>
          <StatCard label="Suites" value={d.suites.length} />
          <StatCard label="Test files reused" value={files ? `${Math.round((100 * d.report.files.reused) / files)}%` : 'None yet'} hint="Passed on the same code, so not run again" />
          <StatCard label="Failing" value={d.report.failing.length} tone={d.report.failing.length ? 'destructive' : undefined} />
          <StatCard label="Flaky" value={d.report.flaky.length} tone={d.report.flaky.length ? 'warning' : undefined} hint="Failed and passed on the same code" />
        </Stats>
        <NeedsALook r={d.report} />
        <Card className="overflow-hidden">{d.runs.length
          ? <Listed items={d.runs} text={(r) => `${r.selection} ${r.ok ? 'passed' : 'failed'} ${r.suites.map((s) => `${s.id} ${s.failed.join(' ')}`).join(' ')}`} label="test runs" size={10} filter={{ label: 'Result', of: (r) => (r.ok ? 'Passed' : 'Failed') }}>{(shown) => <ul aria-label="Test runs" className="divide-y">{shown.map((r) => <RunLine key={r.at} r={r} />)}</ul>}</Listed>
          : <EmptyState icon={FlaskConical} title="No test run recorded yet">Runs from here and from the terminal are listed together.</EmptyState>}</Card>
      </div>
    );
  }}</Loader>;
}
