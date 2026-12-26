// Releases: one version from this computer through each environment to people. The same page on a person's own
// computer and on the company server, where it shows that person's computer and asks it to do the work.
import { useEffect, type ReactNode } from 'react';
import { Bug, CircleCheck, CircleX, ClipboardCheck, ExternalLink, KeyRound, Laptop, LoaderCircle, Pencil, Play, Plus, Rocket, Server, Settings2, ThumbsDown, Trash2, Undo2, Workflow } from 'lucide-react';
import { act, can, onHost, useApi, when } from '../api.ts';
import { setQuery, useLocation } from '../router.ts';
import { Badge, toneOf, type Tone } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { NativeSelect } from '../components/ui/input.tsx';
import { Switch } from '../components/ui/misc.tsx';
import { EmptyState, Loader, Notice, PageHeader, perform } from '../components/app.tsx';
import { PageTabs } from '../components/PageTabs.tsx';
import { FormAction, type FormField } from '../components/forms.tsx';
import { NextVersion, ReleaseStep, type NextStep } from './Engineering.tsx';

interface Last { id: string; what: string; state: string; at: number; summary: string; good: boolean }
interface Place { name: string; approval: boolean; urls: Record<string, string>; deploy?: string; smoke?: string; rollback?: string; tests?: string; only?: string; runs?: string; secrets?: string[]; state?: { what: string; at: string; note?: string }; last?: Last }
interface Asked { id: string; action: string; at: number; state: string; said?: string }
interface Remote { computers: { id: string; name: string; on: boolean }[]; id?: string; name?: string; on?: boolean; allows?: string; asked?: Asked[] }
interface Release extends NextStep { kind: string; branch: string | null; standing: { candidate?: string; tested: boolean; approved: boolean; published: boolean }; issues: number[]; refused?: string; verdict: { go: boolean; reasons: { what: string; ok: boolean; detail: string }[] }; events: { at: string; what: string; env?: string; note?: string }[] }
interface Data {
  repository: boolean; remote?: Remote; workspace: string; problem?: string; cases: number; tags: string[]; here: { urls: Record<string, string>; last?: Last }; places: Place[]; release: Release | null;
  suggestion?: { version: string; why: string; commits: number }; bugs: { id: string; title: string; severity: string; seen: number; filed?: string; item?: string }[]; github: string | null;
  setup: { check: string; tests: string; automate: { board: boolean; github: boolean }; board: string | null; ci: string; workflow: string };
  going?: { step: string; since: number }; ended?: { step: string; ok: boolean; lines: string[]; at: number };
}

const STATE: Record<string, { name: string; tone: Tone }> = {
  deployed: { name: 'Deployed, not checked', tone: 'info' }, 'deploy-failed': { name: 'Deploy failed', tone: 'destructive' }, smoked: { name: 'Works', tone: 'success' }, 'smoke-failed': { name: 'Does not work', tone: 'destructive' }, 'rolled-back': { name: 'Rolled back', tone: 'warning' },
};
const ACTION: Record<string, string> = { 'qa-start': 'Run tests', 'qa-stop': 'Stop a run', 'release-plan': 'Plan a release', 'release-step': 'Take the next step', 'inbox-approve': 'File an issue', 'release-no-go': 'No-go', 'release-rollback': 'Roll back', 'release-abandon': 'Abandon the release' };

function RunTests({ d, on, only, extra, onDone }: { d: Data; on?: string; only?: string; extra: Record<string, unknown>; onDone: () => void }) {
  if (!d.cases) return null;
  const tags = only ? [only] : d.tags;
  if (!tags.length) return onHost ? null : <Button asChild size="sm" variant="outline"><a href="/app/qa"><Play />Choose tests</a></Button>;
  return <FormAction action="qa-start" extra={{ ...extra, ...(on ? { on } : {}) }} label="Run tests" size="sm" icon={Play} title={on ? `Run tests on ${on}` : 'Run tests on your computer'} submit="Run" onDone={onDone}
    description={only ? `Only cases tagged ${only} may run on ${on}.` : 'Every case with the tag is carried out, each step with a picture. What fails is listed under Bugs.'}
    fields={[{ name: 'tag', label: 'Cases tagged', kind: 'select', options: tags, value: tags.includes('smoke') ? 'smoke' : tags[0]! }]} />;
}

function Stage({ icon: Icon, name, badge, urls, last, children }: { icon: typeof Laptop; name: string; badge?: ReactNode; urls: Record<string, string>; last?: Last; children?: ReactNode }) {
  return (
    <li className="flex min-w-60 flex-1 items-stretch gap-3">
      <Card className="flex w-full flex-col">
        <CardHeader><div className="flex items-center gap-2"><Icon className="size-4 shrink-0 text-primary" aria-hidden /><CardTitle className="min-w-0 truncate first-letter:uppercase">{name}</CardTitle><span className="ml-auto">{badge}</span></div></CardHeader>
        <CardContent className="grid flex-1 content-start gap-2 pt-3 text-sm">
          {Object.entries(urls).map(([p, u]) => <a key={p} href={u} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-1 text-primary underline-offset-2 hover:underline"><span className="truncate">{u.replace(/^https?:\/\//, '')}</span><ExternalLink className="size-3 shrink-0" aria-hidden /></a>)}
          {last ? <p className="text-muted-foreground"><Badge variant={last.state === 'running' ? 'info' : last.good ? 'success' : 'destructive'}>{last.state === 'running' ? 'Testing' : last.summary}</Badge> {when(last.at)}{onHost ? null : <> <a className="underline" href={`/app/qa?run=${last.id}`}>Open</a></>}</p> : <p className="text-muted-foreground">Not tested yet</p>}
        </CardContent>
        {children ? <CardFooter className="flex-wrap gap-2">{children}</CardFooter> : null}
      </Card>
    </li>
  );
}

const environmentFields = (d: Data, e?: Place): FormField[] => [
  ...(e ? [] : [{ name: 'name', label: 'Name', required: true, placeholder: 'staging' }]),
  { name: 'url', label: 'Address', value: Object.values(e?.urls ?? {})[0] ?? '', placeholder: 'https://staging.example.com', hint: 'Where your app answers there. Tests go to it' },
  ...(Object.keys(d.here.urls).length > 1 ? [{ name: 'project', label: 'Project', kind: 'select' as const, options: Object.keys(d.here.urls) }] : []),
  { name: 'deploy', label: 'Deploy command', value: e?.deploy ?? '', placeholder: 'npm run deploy:staging' },
  { name: 'smoke', label: 'Check command', value: e?.smoke ?? '', hint: 'Runs after a deploy' },
  { name: 'rollback', label: 'Roll back command', value: e?.rollback ?? '' },
  { name: 'tests', label: 'Tests after a deploy', value: e?.tests ?? '', placeholder: 'tag:smoke' },
  { name: 'only', label: 'Only tests tagged', value: e?.only ?? '', hint: 'Needed for production: the cases that are safe where real people are' },
  { name: 'runs', label: 'Commands run', kind: 'select', value: e?.runs ?? 'here', options: [{ value: 'here', label: 'On this computer' }, { value: 'github', label: 'On GitHub Actions' }] },
  { name: 'approval', label: 'Needs a go from a person', kind: 'check', value: e?.approval ?? false },
];

function Environments({ d, reload }: { d: Data; reload: () => void }) {
  const s = d.setup, wanted = s.ci !== 'not needed';
  return (
    <Card>
      <CardHeader><div className="flex flex-wrap items-center gap-2"><Settings2 className="size-5 text-primary" aria-hidden /><CardTitle className="mr-auto">Set up</CardTitle><FormAction action="environment-save" label="Add an environment" size="sm" icon={Plus} title="Add an environment" submit="Save" fields={environmentFields(d)} onDone={reload} /></div>
        <CardDescription>Kept in your repository, so a change is reviewed like code.</CardDescription></CardHeader>
      <CardContent className="grid gap-4 pt-3 text-sm">
        <ul className="divide-y rounded-lg border">{d.places.map((e) => (
          <li key={e.name} className="flex flex-wrap items-center gap-2 px-3 py-2.5"><div className="min-w-0 flex-1"><p className="font-medium first-letter:uppercase">{e.name}</p><p className="break-words text-xs text-muted-foreground">{e.deploy ? <>Deploys with <code className="font-mono">{e.deploy}</code> {e.runs === 'github' ? 'on GitHub' : 'on this computer'}</> : 'You deploy it yourself and record it here'}{e.tests ? `, then runs ${e.tests}` : ''}{e.secrets?.length ? `. Secrets on GitHub: ${e.secrets.join(', ')}` : ''}</p></div>
            {e.runs === 'github' ? <FormAction action="release-secret" confirm extra={{ env: e.name }} label="Add a secret" size="sm" variant="ghost" icon={KeyRound} title={`Add a secret for ${e.name}`} submit="Store on GitHub" onDone={reload} description="It goes straight to GitHub and is kept nowhere else. The deploy command reads it by its name." fields={[{ name: 'name', label: 'Name', required: true, placeholder: 'DEPLOY_TOKEN' }, { name: 'value', label: 'Value', kind: 'password', required: true }]} /> : null}
            <FormAction action="environment-save" extra={{ name: e.name }} label="Edit" size="sm" variant="ghost" icon={Pencil} title={`Edit ${e.name}`} submit="Save" fields={environmentFields(d, e)} onDone={reload} />
            {d.places.length > 1 ? <Button size="sm" variant="ghost" aria-label={`Remove ${e.name}`} onClick={() => void perform(() => act('environment-remove', { name: e.name, confirm: true }), reload)}><Trash2 /></Button> : null}</li>))}</ul>
        <p className="text-muted-foreground">A candidate is tested with {s.check ? <code className="font-mono text-xs">{s.check}</code> : 'what you check by hand'}{s.tests ? <> and the cases {s.tests}</> : null}.</p>
        {wanted ? <div className="flex flex-wrap items-center gap-3"><p className="min-w-48 flex-1">{s.ci === 'current' ? 'The GitHub Actions workflow is up to date. It has to be pushed before it can start.' : s.ci === 'theirs' ? `${s.workflow} is your own, so it is left alone.` : `The GitHub Actions workflow is ${s.ci === 'missing' ? 'not written yet' : 'out of date'}.`}</p>
          {s.ci === 'missing' || s.ci === 'changed' ? <FormAction action="release-ci" confirm label="Write the workflow" size="sm" icon={Workflow} title="Set up deploys on GitHub?" submit="Set it up" onDone={reload} description={`Writes ${s.workflow} and makes the environments on ${d.github ?? 'GitHub'}. Commit and push it on the Git page afterwards.`} fields={[]} /> : null}</div> : null}
        <ul className="grid gap-3">{([
          ['board', 'Move issues on the project board', d.setup.board ? `On ${d.setup.board}: ready for QA, testing, staging, ready to release, released. Only forward.` : 'No project board is connected. Connect one in setup.'],
          ['github', 'Make the release on GitHub', 'A draft with the notes and the go or no-go record when you publish; public when the release is finished.'],
        ] as const).map(([what, name, about]) => <li key={what} className="flex items-start gap-3"><Switch aria-label={name} checked={s.automate[what]} disabled={what === 'board' && !d.setup.board} onCheckedChange={(on) => void perform(() => act('release-automate', { what, on }), reload)} /><div><p className="font-medium">{name}</p><p className="text-xs text-muted-foreground">{about}</p></div></li>)}</ul>
      </CardContent>
    </Card>
  );
}

function OpenRelease({ d, x, extra, reload }: { d: Data; x: Release; extra: Record<string, unknown>; reload: () => void }) {
  const deciding = x.asks.name === 'approve', live = d.places.filter((e) => e.rollback && ['deployed', 'smoked', 'smoke-failed'].includes(e.state?.what ?? ''));
  return (
    <Card>
      <CardHeader><div className="flex flex-wrap items-center gap-2"><Rocket className="size-5 text-primary" aria-hidden /><CardTitle className="font-mono">{x.version}</CardTitle>{x.kind === 'hotfix' ? <Badge variant="warning">Hotfix</Badge> : null}
        {(['tested', 'approved', 'published'] as const).map((k) => <Badge key={k} variant={x.standing[k] ? 'success' : 'secondary'} className="capitalize">{x.standing[k] ? k : `Not ${k}`}</Badge>)}</div>
        <CardDescription>Next: {x.next.why}.{x.issues.length ? ` Issues in it: ${x.issues.map((n) => `#${n}`).join(', ')}.` : ''}</CardDescription></CardHeader>
      <CardContent className="grid gap-4 pt-3 text-sm">
        {x.standing.candidate && !x.standing.published ? <section aria-label="Go or no-go" className="grid gap-2"><h3 className="font-medium">{x.verdict.go ? 'Nothing stands against a go' : 'Not ready for a go'}</h3>
          <ul className="grid gap-1.5">{x.verdict.reasons.map((r) => <li key={r.what} className="flex items-start gap-2">{r.ok ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-label="Yes" /> : <CircleX className="mt-0.5 size-4 shrink-0 text-destructive" aria-label="No" />}<span className="min-w-0 break-words">{r.what}<span className="text-muted-foreground">: {r.detail}</span></span></li>)}</ul></section> : null}
        <details><summary className="cursor-pointer font-medium">What happened</summary><ul className="mt-2 grid gap-1 text-muted-foreground">{x.events.map((e, i) => <li key={i} className="break-words">{when(e.at)}: {e.what.replace(/-/g, ' ')}{e.env ? ` ${e.env}` : ''}{e.note ? `, ${e.note}` : ''}</li>)}</ul></details>
      </CardContent>
      <CardFooter className="flex-wrap gap-2">
        {d.going ? null : <ReleaseStep key={x.next.command} x={x} extra={extra} against={deciding && !x.verdict.go} onDone={reload} />}
        {x.standing.candidate && !x.standing.published && x.refused === undefined ? <FormAction action="release-no-go" confirm extra={extra} label="No-go" size="sm" icon={ThumbsDown} title={`No-go for ${x.version}?`} submit="Say no-go" onDone={reload} description="Recorded with your reason. A fix then needs a new candidate, tested again." fields={[{ name: 'words', label: 'Why', kind: 'area', required: true }]} /> : null}
        {live.map((e) => <FormAction key={e.name} action="release-rollback" confirm extra={{ ...extra, env: e.name }} label={`Roll back ${e.name}`} size="sm" icon={Undo2} title={`Roll back ${e.name}?`} submit="Roll back" onDone={reload} description={<>It runs <code className="font-mono text-xs">{e.rollback}</code>.</>} fields={[{ name: 'words', label: 'What failed', kind: 'area', required: true }]} />)}
        {!x.standing.published ? <FormAction action="release-abandon" confirm extra={extra} label="Abandon" size="sm" variant="ghost" icon={Trash2} title={`Abandon ${x.version}?`} submit="Abandon" onDone={reload} description="Its branch and commits are kept." fields={[{ name: 'words', label: 'Why', required: true }]} /> : null}
      </CardFooter>
    </Card>
  );
}

function FromServer({ r }: { r: Remote }) {
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2 text-sm"><Laptop className="size-4 text-primary" aria-hidden />{r.computers.length > 1 ? <NativeSelect aria-label="Computer" className="w-auto" value={r.id} onChange={(e) => setQuery('computer', e.target.value)}>{r.computers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</NativeSelect> : <span className="font-medium">{r.name}</span>}<Badge variant={r.on ? 'success' : 'warning'}>{r.on ? 'Connected' : 'Not connected now'}</Badge><span className="text-muted-foreground">Everything here runs on this computer of yours.</span></div>
      {r.allows === 'tests' ? <Notice tone="info">This computer lets you start tests and the steps before production from here. The go and production are done on the computer.</Notice> : null}
      {r.asked?.length ? <ul aria-label="Asked of your computer" className="divide-y rounded-lg border text-sm">{r.asked.slice(0, 5).map((a) => <li key={a.id} className="flex flex-wrap items-center gap-2 px-3 py-2"><Badge variant={a.state === 'done' ? 'success' : a.state === 'failed' ? 'destructive' : 'info'} className="capitalize">{a.state}</Badge><span className="font-medium">{ACTION[a.action] ?? a.action}</span><span className="min-w-0 break-words text-muted-foreground">{a.said ?? ''}</span><span className="ml-auto text-xs text-muted-foreground">{when(a.at)}</span></li>)}</ul> : null}
    </div>
  );
}

export function PipelinePage() {
  const computer = useLocation().query.get('computer') ?? '';
  const data = useApi<Data>(computer ? `pipeline?computer=${encodeURIComponent(computer)}` : 'pipeline'), { reload } = data, d = data.data;
  const busy = Boolean(d?.going || d?.here?.last?.state === 'running' || d?.places?.some((e) => e.last?.state === 'running') || d?.remote);
  useEffect(() => { if (!busy) return; const t = setInterval(reload, 3000); return () => clearInterval(t); }, [busy, reload]);
  return (
    <>
      <PageHeader icon={Rocket} title="Releases" description="A version on its way from your computer, through each environment, to people."
        actions={d?.repository && !d.release && d.suggestion ? <FormAction action="release-plan" extra={d.remote ? { computer: d.remote.id } : {}} label="Plan a release" variant="default" icon={Rocket} title="Plan a release" submit="Plan" onDone={reload} description={`${d.suggestion.version} is suggested because ${d.suggestion.why}. Planning publishes nothing.`} fields={[{ name: 'version', label: 'Version', hint: 'patch, minor, major or a number', value: d.suggestion.version, required: true }]} /> : null} />
      <Loader loaded={data}>{(x) => {
        const r = x.remote, extra = r?.id ? { computer: r.id } : {};
        if (r && !r.computers.length) return <Card><EmptyState icon={Laptop} title="None of your computers is connected">Your code and tests stay on your computer. Open OneCrew OS there, connect it on its Company server page, and allow tests and releases from here.</EmptyState></Card>;
        if (!x.repository) return <Card><EmptyState icon={Rocket} title="This workspace is not a git repository">Releases are numbered from git history.</EmptyState></Card>;
        return (
          <div className="grid gap-6">
            {r ? <FromServer r={r} /> : null}
            {x.problem ? <Notice>{x.problem}</Notice> : null}
            {x.going ? <p role="status" className="flex items-center gap-2 rounded-lg bg-info/10 px-3 py-2 text-sm text-info"><LoaderCircle className="size-4 animate-spin" aria-hidden />Running since {when(x.going.since)}: {x.going.step}</p>
              : x.ended && !x.ended.ok ? <div role="alert" className="grid gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"><p className="font-medium">Did not work: {x.ended.step}</p><pre className="max-h-60 overflow-auto whitespace-pre-wrap font-mono text-xs">{x.ended.lines.join('\n')}</pre></div> : null}
            <ol aria-label="Where a version goes" className="flex flex-wrap gap-3">
              <Stage icon={Laptop} name="Your computer" urls={x.here.urls} last={x.here.last}>{x.cases ? <RunTests d={x} extra={extra} onDone={reload} /> : null}</Stage>
              {x.places.map((e) => <Stage key={e.name} icon={e.approval ? Rocket : Server} name={e.name} urls={e.urls} last={e.last} badge={e.state ? <Badge variant={STATE[e.state.what]?.tone ?? 'secondary'}>{STATE[e.state.what]?.name ?? e.state.what}</Badge> : x.release ? <Badge variant="secondary">Not there yet</Badge> : null}>{x.cases && Object.keys(e.urls).length ? <RunTests d={x} on={e.name} only={e.only} extra={extra} onDone={reload} /> : null}</Stage>)}
            </ol>
            <PageTabs label="Parts of a release" tabs={[
              { id: 'release', label: 'Release', content: () => <>{x.release ? <OpenRelease d={x} x={x.release} extra={extra} reload={reload} /> : <Card><EmptyState icon={Rocket} title="No release is open" className="py-10">{x.suggestion?.commits ? `${x.suggestion.commits} commit${x.suggestion.commits === 1 ? '' : 's'} since the last one. Next would be ${x.suggestion.version}.` : 'Nothing new since the last one.'}</EmptyState></Card>}{onHost ? null : <NextVersion />}</> },
              { id: 'bugs', label: `Bugs found (${x.bugs.length})`, content: () => <Card><CardHeader><div className="flex items-center gap-2"><Bug className="size-5 text-primary" aria-hidden /><CardTitle>Bugs found by tests</CardTitle></div></CardHeader>
                <CardContent className="pt-3">{x.bugs.length ? <ul className="divide-y rounded-lg border text-sm">{x.bugs.map((b) => <li key={b.id} className="flex flex-wrap items-center gap-2 px-3 py-2.5"><Badge variant={toneOf(b.severity)} className="capitalize">{b.severity}</Badge><span className="min-w-0 flex-1 break-words">{b.title}</span>{b.filed ? <span className="text-xs text-muted-foreground">Filed as {b.filed}</span> : b.item && can('inbox-approve') ? <Button size="sm" variant="outline" onClick={() => void perform(() => act('inbox-approve', { ...extra, id: b.item, confirm: true }), reload)}>File on GitHub</Button> : null}</li>)}</ul>
                  : <p className="flex items-center gap-2 text-sm text-muted-foreground"><ClipboardCheck className="size-4" aria-hidden />{x.cases ? 'None is open.' : `No test cases yet. Write them on the Tests page${onHost ? ' of your computer' : ''}.`}</p>}</CardContent></Card> },
              { id: 'environments', label: 'Environments and automation', show: !onHost, content: () => <Environments d={x} reload={reload} /> },
            ]} />
          </div>);
      }}</Loader>
    </>
  );
}
