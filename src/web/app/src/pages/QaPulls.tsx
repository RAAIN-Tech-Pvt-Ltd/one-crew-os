// Testing by itself: each open pull request with how its test went, and what the team wants to follow from it.
import { useEffect } from 'react';
import { Bot, ExternalLink, FileCode2, GitPullRequest, Play, Settings2, Workflow } from 'lucide-react';
import { act, can, useApi, when } from '../api.ts';
import { setQuery } from '../router.ts';
import { Badge, type Tone } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { EmptyState, Loader, Notice, perform } from '../components/app.tsx';
import { FormAction, type FormField } from '../components/forms.tsx';
import { PageTabs } from '../components/PageTabs.tsx';
import { Listed } from '../components/list.tsx';

interface Moves { status?: string; addLabels?: string[]; removeLabels?: string[]; review?: string }
interface Flow { started?: Moves; passed?: Moves; failed?: Moves; rework: { by: 'person' | 'agent'; ask: boolean; rounds: number } }
interface PullLine { number: number; title: string; url: string; by?: string; draft?: boolean; fork?: boolean; sha: string; outcome?: string; stale?: boolean; said?: string; at?: number; run?: string; rounds?: number }
interface Data { problem?: string; auto: { at: string; paused: boolean } | null; ticking: boolean; environments: string[]; flow: Flow; statuses: { value: string; label: string }[]; labels: string[]; workflow: boolean; pulls: PullLine[] }

const OUTCOME: Record<string, { text: string; tone: Tone }> = {
  running: { text: 'Testing now', tone: 'info' }, passed: { text: 'Passed', tone: 'success' }, failed: { text: 'Failed', tone: 'destructive' }, blocked: { text: 'Could not run', tone: 'warning' }, nothing: { text: 'Nothing to test', tone: 'secondary' },
};
const NOT_YET = { text: 'Not tested yet', tone: 'secondary' as const };
const outcomeOf = (p: PullLine) => (p.outcome && !p.stale ? OUTCOME[p.outcome] ?? NOT_YET : p.stale ? { text: 'New commit, not tested yet', tone: 'secondary' as const } : NOT_YET);

const MOMENTS = [['started', 'When a test starts'], ['passed', 'When it passes'], ['failed', 'When it fails']] as const;
function told(d: Data, m: Moves | undefined): string {
  if (!m) return 'The board and the labels stay as they are';
  return [m.status ? `Issue moves to ${d.statuses.find((s) => s.value === m.status)?.label ?? m.status}` : '', m.addLabels?.length ? `adds ${m.addLabels.join(', ')}` : '', m.removeLabels?.length ? `removes ${m.removeLabels.join(', ')}` : '', m.review === 'approve' ? 'approves the pull request' : m.review ? 'asks for changes on the pull request' : ''].filter(Boolean).join('; ');
}

function FlowCard({ d, onDone }: { d: Data; onDone: () => void }) {
  const fields = (part: 'started' | 'passed' | 'failed'): FormField[] => {
    const now = d.flow[part] ?? {};
    return [
      { name: 'status', label: 'Move its issues to', kind: 'select', value: now.status ?? '', options: [{ value: '', label: 'Do not move them' }, ...d.statuses], ...(d.statuses.length ? {} : { hint: 'No board is connected yet. In the terminal: onecrew board map --auto' }) },
      ...(d.labels.length ? [{ name: 'addLabels', label: 'Add labels', kind: 'checks' as const, options: d.labels, value: now.addLabels ?? [] }, { name: 'removeLabels', label: 'Remove labels', kind: 'checks' as const, options: d.labels, value: now.removeLabels ?? [] }] : []),
      ...(part === 'started' ? [] : [{ name: 'review', label: part === 'passed' ? 'Approve the pull request' : 'Ask for changes on the pull request', kind: 'check' as const, value: Boolean(now.review), hint: 'As the GitHub account that is signed in here' }]),
    ];
  };
  return (
    <Card><CardHeader><CardTitle>What follows a test</CardTitle><CardDescription>Set it the way your team works. Only board columns and labels that already exist are used.</CardDescription></CardHeader>
      <CardContent className="pt-3"><ul className="divide-y rounded-lg border text-sm">
        {MOMENTS.map(([part, label]) => (
          <li key={part} className="flex flex-wrap items-center gap-3 px-3 py-2.5"><div className="min-w-0 flex-1"><p className="font-medium">{label}</p><p className="break-words text-xs text-muted-foreground">{told(d, d.flow[part])}</p></div>
            <FormAction action="qa-flow" extra={{ part }} label="Change" size="sm" variant="outline" icon={Settings2} title={label} submit="Save" fields={fields(part)} onDone={onDone} /></li>))}
        <li className="flex flex-wrap items-center gap-3 px-3 py-2.5"><div className="min-w-0 flex-1"><p className="font-medium">Rework after a failure</p><p className="text-xs text-muted-foreground">{d.flow.rework.by === 'agent' ? `An agent fixes it on its own branch and it is tested again, up to ${d.flow.rework.rounds} times, ${d.flow.rework.ask ? 'after you say yes in the Inbox' : 'without asking'}` : 'A person does it'}</p></div>
          <FormAction action="qa-flow" extra={{ part: 'rework' }} label="Change" size="sm" variant="outline" icon={Bot} title="Rework after a failure" submit="Save" onDone={onDone} fields={[
            { name: 'by', label: 'Who does the rework', kind: 'select', value: d.flow.rework.by, options: [{ value: 'person', label: 'A person' }, { value: 'agent', label: 'An agent' }] },
            { name: 'ask', label: 'Ask me before an agent starts', kind: 'check', value: d.flow.rework.ask, when: (v) => v.by === 'agent' },
            { name: 'rounds', label: 'Tries before a person takes over', kind: 'select', value: String(d.flow.rework.rounds), options: ['1', '2', '3', '4', '5'], when: (v) => v.by === 'agent' },
          ]} /></li>
      </ul></CardContent></Card>
  );
}

export function PullTests() {
  const data = useApi<Data>('qa-pulls'), { reload } = data, busy = data.data?.pulls.some((p) => p.outcome === 'running') === true;
  useEffect(() => { if (!busy) return; const t = setInterval(reload, 5000); return () => clearInterval(t); }, [busy, reload]);
  return <Loader loaded={data}>{(d) => (
    <div className="grid gap-6">
      <Card><CardHeader><CardTitle>Every pull request, tested by itself</CardTitle><CardDescription>OneCrew works out what to test from the issue, the test plan and the parts that changed, uses the app like a tester would, and writes the result on the pull request, on its issue and in your Inbox.</CardDescription></CardHeader>
        <CardContent className="grid gap-3 pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={d.auto ? 'success' : 'secondary'}>{d.auto ? `On, ${d.auto.at}` : 'Off'}</Badge>
            {can('qa-auto') ? <Button size="sm" variant={d.auto ? 'outline' : 'default'} onClick={() => void perform(() => act('qa-auto', { on: !d.auto }), reload)}>{d.auto ? 'Turn off' : 'Turn on for this computer'}</Button> : null}
            {can('qa-ci') ? <Button size="sm" variant="outline" onClick={() => void perform(() => act('qa-ci', {}), reload)}><Workflow />{d.workflow ? 'Update the GitHub Actions workflow' : 'Run on GitHub Actions instead'}</Button> : null}
          </div>
          {d.auto && !d.ticking ? <Notice><span className="mb-2 block">This computer does not run scheduled jobs yet, so nothing starts by itself.</span><FormAction action="schedule-install" confirm label="Let this computer run them" size="sm" icon={Play} title="Run scheduled jobs on this computer?" submit="Turn it on" description="It adds an entry to this computer's own scheduler that looks for due jobs every 15 minutes, also when OneCrew is closed. onecrew schedule uninstall removes it." fields={[]} onDone={reload} /></Notice> : null}
          {d.problem ? <Notice>{d.problem}</Notice> : null}
        </CardContent></Card>
      <PageTabs small param="part" label="Parts of pull request tests" tabs={[
        { id: 'pulls', label: 'Pull requests', content: () => <Card className="overflow-hidden">{d.pulls.length ? <Listed items={d.pulls} text={(p) => `#${p.number} ${p.title} ${p.by ?? ''} ${p.said ?? ''}`} label="pull requests" filter={{ label: 'Result', of: (p) => outcomeOf(p).text }}>{(shown) => <ul aria-label="Pull requests" className="divide-y">{shown.map((p) => (
        <li key={p.number} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4">
          <div className="min-w-0 flex-1"><p className="break-words font-medium"><a className="hover:underline" href={p.url} target="_blank" rel="noreferrer">#{p.number} {p.title}<ExternalLink className="ml-1 inline size-3.5 text-muted-foreground" aria-label="opens GitHub" /></a></p>
            <p className="break-words text-sm text-muted-foreground">{[p.said && !p.stale ? p.said : '', p.by ? `by ${p.by}` : '', p.at ? when(p.at) : '', p.rounds ? `reworked by an agent ${p.rounds} ${p.rounds === 1 ? 'time' : 'times'}` : ''].filter(Boolean).join(' · ')}</p></div>
          <Badge variant={outcomeOf(p).tone}>{outcomeOf(p).text}</Badge>
          <div className="flex flex-wrap gap-2">
            {p.run ? <Button size="sm" variant="outline" onClick={() => setQuery('run', p.run!)}>{p.outcome === 'running' ? 'Watch' : 'See the test'}</Button> : null}
            {p.outcome === 'failed' && !p.stale && !p.fork && can('qa-rework') ? <Button size="sm" variant="outline" onClick={() => void perform(() => act('qa-rework', { number: p.number, confirm: true }), reload)}><Bot />Let an agent fix it</Button> : null}
            {p.outcome !== 'running' && can('qa-pull') ? p.fork
              ? <FormAction action="qa-pull" extra={{ number: p.number, fork: true }} confirm label="Test" size="sm" icon={Play} title={`Test #${p.number} from a fork?`} submit="I read it, test it" description="Its code runs on this computer and can use the test accounts. Read the change first." fields={[]} onDone={reload} />
              : <FormAction action="qa-pull" extra={{ number: p.number }} label={p.outcome && !p.stale ? 'Test again' : 'Test'} size="sm" icon={Play} title={`Test #${p.number}`} submit="Test it" onDone={reload}
                fields={[...(d.environments.length ? [{ name: 'on', label: 'Where', kind: 'select' as const, options: [{ value: '', label: 'Its own version of the app' }, ...d.environments] }] : []), { name: 'post', label: 'Write the result on GitHub', kind: 'check', value: true }]} /> : null}
          </div>
        </li>))}</ul>}</Listed> : <EmptyState icon={GitPullRequest} title="No pull request is open">Open one on GitHub and it is listed here with its test.</EmptyState>}</Card> },
        { id: 'after', label: 'What follows a test', show: can('qa-flow'), content: () => <FlowCard d={d} onDone={reload} /> },
      ]} />
      <p className="flex items-start gap-2 text-sm text-muted-foreground"><FileCode2 className="mt-0.5 size-4 shrink-0" aria-hidden />How a pull request&apos;s app is started, or where its preview is, stands in .onecrew/qa.json under projects, pulls.</p>
    </div>)}</Loader>;
}
