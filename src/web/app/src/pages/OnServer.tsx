// Pages of a company server that a computer fills from its own disk: here they show what GitHub and the server hold.
import { Activity, CalendarClock, CircleAlert, CircleCheck, ExternalLink, FolderGit2, ShieldCheck } from 'lucide-react';
import { can, onHost, useApi, when } from '../api.ts';
import { navigate } from '../router.ts';
import { Badge, type Tone } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { EmptyState, Loader, Notice, PageHeader, StatCard, Stats } from '../components/app.tsx';
import { sentence } from '../words.ts';
import { Listed } from '../components/list.tsx';
import { Frame, type Repo } from './GitHub.tsx';
import { PageTabs } from '../components/PageTabs.tsx';
import { JobBook } from '../components/JobBook.tsx';
import { JobsOff, type Hosted } from './Server.tsx';

interface Project { name: string; kind: string; repos: { repo: string; url: string; pulls: number; issues: number; pushed: string; run?: { state: string; url: string; at: string }; release?: { tag: string; url: string; at: string }; problem?: string }[] }
const BAD = ['failure', 'timed_out', 'startup_failure', 'action_required'];
const runTone = (s: string): { text: string; tone: Tone } => (s === 'success' ? { text: 'Passed', tone: 'success' } : BAD.includes(s) ? { text: 'Failed', tone: 'destructive' } : ['queued', 'in_progress', 'pending', 'waiting', 'requested'].includes(s) ? { text: 'Running', tone: 'info' } : { text: s.replaceAll('_', ' ') || 'No runs', tone: 'secondary' });

type ProjectRepo = Project['repos'][number];
const stands = (r: ProjectRepo): string => (r.problem ? 'Cannot be read' : !r.run ? 'No tests yet' : BAD.includes(r.run.state) ? 'Tests fail' : r.run.state === 'success' ? 'Healthy' : 'Tests running');
const TONES: Record<string, Tone> = { 'Cannot be read': 'warning', 'No tests yet': 'secondary', 'Tests fail': 'destructive', Healthy: 'success', 'Tests running': 'info' };
export function HostedProjectsPage() {
  const data = useApi<{ projects: Project[] }>('github-projects'), to = (page: string, r: string) => navigate(`/${page}?repo=${encodeURIComponent(r)}`);
  return (
    <>
      <PageHeader icon={FolderGit2} title="Projects" description="Your products and projects with their repositories: what is open, whether the tests pass, and what was released last." />
      <Loader loaded={data}>{(d) => {
        const all = d.projects.flatMap((p) => p.repos), sum = (f: (r: ProjectRepo) => number) => all.reduce((n, r) => n + (r.problem ? 0 : f(r)), 0), failing = all.filter((r) => stands(r) === 'Tests fail').length;
        const worst = (p: Project): string => ['Tests fail', 'Cannot be read', 'Tests running', 'Healthy', 'No tests yet'].find((s) => p.repos.some((r) => stands(r) === s)) ?? 'No repository';
        if (!d.projects.length) return <Card><EmptyState icon={FolderGit2} title="No repository is open to you yet">Your repositories come from your GitHub teams. A company owner reads them with Sync with GitHub on the People page.</EmptyState></Card>;
        return <>
          <Stats><StatCard label="Repositories" value={all.length} icon={FolderGit2} /><StatCard label="Open pull requests" value={sum((r) => r.pulls)} /><StatCard label="Open issues" value={sum((r) => r.issues)} /><StatCard label="Tests fail" value={failing} tone={failing ? 'destructive' : 'success'} hint={failing ? 'Look at these first' : 'None'} /></Stats>
          <Listed items={d.projects} text={(p) => `${p.name} ${p.kind} ${p.repos.map((r) => r.repo).join(' ')}`} label="projects" size={12} loose filter={{ label: 'State', of: worst }}>{(shown) => <div className="grid gap-4 @4xl:grid-cols-2">{shown.map((p) => (
            <Card key={p.kind + p.name} className="self-start"><CardHeader><div className="flex items-start gap-3"><span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/12 text-primary"><FolderGit2 className="size-5" aria-hidden /></span><div className="min-w-0 flex-1"><CardTitle>{p.name}</CardTitle><CardDescription>{sentence(p.kind)}, {p.repos.length} {p.repos.length === 1 ? 'repository' : 'repositories'}</CardDescription></div></div></CardHeader>
              <CardContent className="grid gap-3 pt-3">{p.repos.length ? p.repos.map((r) => { const s = stands(r); return (
                <section key={r.repo} aria-label={r.repo} className="grid gap-3 rounded-lg border p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2"><a href={r.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 break-words font-medium hover:underline">{r.repo.split('/')[1]}<span className="sr-only"> (opens GitHub)</span></a>{r.run ? <a href={r.run.url} target="_blank" rel="noreferrer"><Badge variant={TONES[s] ?? 'secondary'}>{s}</Badge></a> : <Badge variant={TONES[s] ?? 'secondary'}>{s}</Badge>}</div>
                  {r.problem ? <Notice>{r.problem}</Notice> : <><dl className="grid grid-cols-2 gap-x-4 gap-y-2 @xl:grid-cols-4">{[['Pull requests', String(r.pulls)], ['Issues', String(r.issues)], ['Last release', r.release ? `${r.release.tag}, ${when(r.release.at)}` : 'None yet'], ['Last change', when(r.pushed)]].map(([k, v]) => <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="break-words">{v}</dd></div>)}</dl>
                    <div className="flex flex-wrap gap-1.5"><Button size="sm" variant="outline" onClick={() => to('pulls', r.repo)}>Work</Button><Button size="sm" variant="outline" onClick={() => to('qa', r.repo)}>Tests</Button><Button size="sm" variant="outline" onClick={() => to('pipeline', r.repo)}>Releases</Button></div></>}
                </section>); }) : <p className="text-sm text-muted-foreground">No repository is connected to it yet. An owner connects one in Setup.</p>}</CardContent></Card>))}</div>}</Listed>
        </>;
      }}</Loader>
    </>
  );
}

interface Quality { branch: string; checks: { name: string; state: string; at: string; url: string }[]; alerts?: { severity: string; title: string; url: string }[]; noAlerts?: string; protected: boolean | null; rules: { name: string; ok: boolean }[] }

export function HostedQualityPage() {
  return <Frame icon={ShieldCheck} title="Checks" description="Whether the main branch is healthy: its last checks, known security problems in what it uses, and the files a good repository has.">{(repo) => <QualityOf key={repo.repo} repo={repo} />}</Frame>;
}
function QualityOf({ repo }: { repo: Repo }) {
  const data = useApi<Quality>(`github-quality?repo=${encodeURIComponent(repo.repo)}`);
  return <Loader loaded={data}>{(d) => {
    const failing = d.checks.filter((c) => BAD.includes(c.state));
    return <div className="grid gap-6">
      {failing.length ? <Notice>{failing.length} of {d.checks.length} checks fail on {d.branch}.</Notice> : null}
      <PageTabs label="Kinds of check" tabs={[
        { id: 'checks', label: 'Checks', content: () => <Card className="overflow-hidden"><CardHeader><CardTitle>Last checks on {d.branch}</CardTitle></CardHeader>{d.checks.length ? <ul className="divide-y border-t">{[...failing, ...d.checks.filter((c) => !failing.includes(c))].map((c) => <li key={c.name} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm"><a href={c.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 break-words font-medium hover:underline">{c.name}</a><span className="text-xs text-muted-foreground">{when(c.at)}</span><Badge variant={runTone(c.state).tone}>{runTone(c.state).text}</Badge></li>)}</ul> : <p className="px-5 pb-5 text-sm text-muted-foreground">No workflow has run on {d.branch}. Set up QA on the Tests page to add the first.</p>}</Card> },
        { id: 'security', label: 'Security', content: () => <Card className="overflow-hidden"><CardHeader><CardTitle>Known security problems in its dependencies</CardTitle></CardHeader>{d.noAlerts ? <p className="px-5 pb-5 text-sm text-muted-foreground">{d.noAlerts}</p> : d.alerts?.length ? <Listed items={d.alerts} text={(a) => `${a.severity} ${a.title}`} label="security problems" size={10} filter={{ label: 'Severity', of: (a) => a.severity }}>{(shown) => <ul className="divide-y border-t">{shown.map((a, i) => <li key={i} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm"><a href={a.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 break-words hover:underline">{a.title}</a><Badge variant={a.severity === 'critical' || a.severity === 'high' ? 'destructive' : 'warning'}>{a.severity}</Badge></li>)}</ul>}</Listed> : <p className="px-5 pb-5 text-sm text-muted-foreground">None is open.</p>}</Card> },
        { id: 'repository', label: 'Repository', content: () => <Card><CardHeader><CardTitle>What a good repository has</CardTitle></CardHeader><CardContent className="grid gap-2 pt-3 text-sm">
        {[...(d.protected === null ? [] : [{ name: `${d.branch} is protected from direct changes`, ok: d.protected }]), ...d.rules].map((r) => <p key={r.name} className="flex items-center gap-2">{r.ok ? <CircleCheck className="size-4 text-success" role="img" aria-label="Yes" /> : <CircleAlert className="size-4 text-warning" role="img" aria-label="No" />}{r.name}</p>)}
        <p className="pt-2 text-xs text-muted-foreground">The full audit reads every file, so it runs where the code is: onecrew audit, or Checks on your own computer.</p></CardContent></Card> },
      ]} />
    </div>;
  }}</Loader>;
}

interface OnHere { name: string; title: string; cadence: string; state: string; elsewhere?: boolean; next?: number }
export function HostedJobsPage() {
  const data = useApi<Hosted>('server'), manages = data.data?.manages === true, roles = useApi<{ roles: OnHere[] }>(manages ? 'roles' : null);
  const on = roles.data?.roles.filter((r) => r.state === 'on' && !r.elsewhere) ?? [];
  return (
    <>
      <PageHeader icon={CalendarClock} title="Scheduled jobs" description="What runs for you by itself, also while your computer is off. Start from a ready-made job or write your own, and change it whenever you like." />
      <JobBook top={data.data && !data.data.mine.allowed ? <JobsOff why={`You can schedule reports now. For a coding agent's jobs: ${data.data.mine.why ?? 'it is switched off'}`} manages={manages} /> : null} more={[
        { id: 'assistants', label: 'Assistants', show: manages, content: () => <Card className="overflow-hidden"><CardHeader><CardTitle>Assistants</CardTitle><CardDescription>Switched on for the company. Change them on the Assistants page.</CardDescription></CardHeader>
          {on.length ? <ul className="divide-y border-t">{on.map((r) => <li key={r.name} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm"><span className="min-w-0 flex-1 font-medium">{r.title}</span><span className="text-xs text-muted-foreground">{r.next ? `Next ${new Date(r.next).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : r.cadence}</span></li>)}</ul>
            : <EmptyState icon={CalendarClock} title="No assistant is on" action={<Button onClick={() => navigate('/roles')}>Choose assistants</Button>}>Turn one on and it works at its set times.</EmptyState>}</Card> },
      ]} />
    </>
  );
}

export function HostedAgentRunsPage() {
  const data = useApi<{ allowed: boolean; why?: string; lines: string[] }>('my-runs');
  return (
    <>
      <PageHeader icon={Activity} title="Runs" description="What your own jobs did on this server, newest first." />
      <Loader loaded={data}>{(d) => !d.allowed ? <JobsOff why={d.why} manages={onHost && can('server-member')} /> : <Card className="overflow-hidden">{d.lines.length ? <Listed items={d.lines} text={(l) => l} label="runs">{(shown) => <ul className="divide-y">{shown.map((l, i) => <li key={i} className="whitespace-pre-wrap break-words px-5 py-3 font-mono text-xs">{l}</li>)}</ul>}</Listed>
        : <EmptyState icon={Activity} title="None of your jobs has run yet" action={<Button onClick={() => navigate('/jobs')}><ExternalLink />Scheduled jobs</Button>}>Add a job, and what it did is listed here.</EmptyState>}</Card>}</Loader>
    </>
  );
}
