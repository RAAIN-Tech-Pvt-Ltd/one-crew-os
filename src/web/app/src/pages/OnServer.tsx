// Pages of a company server that a computer fills from its own disk: here they show what GitHub and the server hold.
import { Activity, CalendarClock, CircleAlert, CircleCheck, ExternalLink, FolderGit2, Laptop, ShieldCheck, SquareCode } from 'lucide-react';
import { useApi, when } from '../api.ts';
import { navigate } from '../router.ts';
import { Badge, type Tone } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { EmptyState, Loader, Notice, PageHeader } from '../components/app.tsx';
import { Listed } from '../components/list.tsx';
import { Frame, type Repo } from './GitHub.tsx';
import { MyAgents, MyJobs, type Hosted } from './Server.tsx';

interface Project { name: string; kind: string; repos: { repo: string; url: string; pulls: number; issues: number; pushed: string; run?: { state: string; url: string; at: string }; release?: { tag: string; url: string; at: string }; problem?: string }[] }
const BAD = ['failure', 'timed_out', 'startup_failure', 'action_required'];
const runTone = (s: string): { text: string; tone: Tone } => (s === 'success' ? { text: 'Passed', tone: 'success' } : BAD.includes(s) ? { text: 'Failed', tone: 'destructive' } : ['queued', 'in_progress', 'pending', 'waiting', 'requested'].includes(s) ? { text: 'Running', tone: 'info' } : { text: s.replaceAll('_', ' ') || 'No runs', tone: 'secondary' });

export function HostedProjectsPage() {
  const data = useApi<{ projects: Project[] }>('github-projects');
  return (
    <>
      <PageHeader icon={FolderGit2} title="Projects" description="Your products and projects with their repositories, as GitHub has them now. Running one on a screen happens on your own computer." />
      <Loader loaded={data}>{({ projects }) => projects.length ? <Listed items={projects} text={(p) => `${p.name} ${p.repos.map((r) => r.repo).join(' ')}`} label="projects" loose>{(shown) => <div className="grid gap-4 @3xl:grid-cols-2">{shown.map((p) => (
        <Card key={p.kind + p.name}><CardHeader><CardTitle>{p.name}</CardTitle><CardDescription>{p.kind}</CardDescription></CardHeader>
          <CardContent className="pt-3">{p.repos.length ? <ul className="divide-y rounded-lg border">{p.repos.map((r) => (
            <li key={r.repo} className="grid gap-2 px-4 py-3 text-sm"><div className="flex flex-wrap items-center gap-2"><a href={r.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 break-words font-medium hover:underline">{r.repo}<span className="sr-only"> (opens GitHub)</span></a>{r.run ? <a href={r.run.url} target="_blank" rel="noreferrer"><Badge variant={runTone(r.run.state).tone}>{runTone(r.run.state).text}</Badge></a> : null}</div>
              {r.problem ? <Notice>{r.problem}</Notice> : <><p className="text-xs text-muted-foreground">{r.release ? `Released ${r.release.tag} ${when(r.release.at)}` : 'Nothing released yet'} · last change {when(r.pushed)}</p>
                <div className="flex flex-wrap gap-1.5"><Button size="sm" variant="outline" onClick={() => navigate(`/pulls?repo=${encodeURIComponent(r.repo)}`)}>{r.pulls} pull requests, {r.issues} issues</Button><Button size="sm" variant="outline" onClick={() => navigate(`/qa?repo=${encodeURIComponent(r.repo)}`)}>Tests</Button><Button size="sm" variant="outline" onClick={() => navigate(`/pipeline?repo=${encodeURIComponent(r.repo)}`)}>Releases</Button></div></>}
            </li>))}</ul> : <p className="text-sm text-muted-foreground">No repository is connected to it yet. An owner connects one in Setup.</p>}</CardContent></Card>))}</div>}</Listed>
        : <Card><EmptyState icon={FolderGit2} title="No repository is open to you yet">Your repositories come from your GitHub teams. A company owner reads them with Sync with GitHub on the People page.</EmptyState></Card>}</Loader>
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
      <Card className="overflow-hidden"><CardHeader><CardTitle>Last checks on {d.branch}</CardTitle></CardHeader>{d.checks.length ? <ul className="divide-y border-t">{[...failing, ...d.checks.filter((c) => !failing.includes(c))].map((c) => <li key={c.name} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm"><a href={c.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 break-words font-medium hover:underline">{c.name}</a><span className="text-xs text-muted-foreground">{when(c.at)}</span><Badge variant={runTone(c.state).tone}>{runTone(c.state).text}</Badge></li>)}</ul> : <p className="px-5 pb-5 text-sm text-muted-foreground">No workflow has run on {d.branch}. Set up QA on the Tests page to add the first.</p>}</Card>
      <Card className="overflow-hidden"><CardHeader><CardTitle>Known security problems in its dependencies</CardTitle></CardHeader>{d.noAlerts ? <p className="px-5 pb-5 text-sm text-muted-foreground">{d.noAlerts}</p> : d.alerts?.length ? <Listed items={d.alerts} text={(a) => `${a.severity} ${a.title}`} label="security problems" size={10} filter={{ label: 'Severity', of: (a) => a.severity }}>{(shown) => <ul className="divide-y border-t">{shown.map((a, i) => <li key={i} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm"><a href={a.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 break-words hover:underline">{a.title}</a><Badge variant={a.severity === 'critical' || a.severity === 'high' ? 'destructive' : 'warning'}>{a.severity}</Badge></li>)}</ul>}</Listed> : <p className="px-5 pb-5 text-sm text-muted-foreground">None is open.</p>}</Card>
      <Card><CardHeader><CardTitle>What a good repository has</CardTitle></CardHeader><CardContent className="grid gap-2 pt-3 text-sm">
        {[...(d.protected === null ? [] : [{ name: `${d.branch} is protected from direct changes`, ok: d.protected }]), ...d.rules].map((r) => <p key={r.name} className="flex items-center gap-2">{r.ok ? <CircleCheck className="size-4 text-success" role="img" aria-label="Yes" /> : <CircleAlert className="size-4 text-warning" role="img" aria-label="No" />}{r.name}</p>)}
        <p className="pt-2 text-xs text-muted-foreground">The full audit reads every file, so it runs where the code is: onecrew audit, or Checks on your own computer.</p></CardContent></Card>
    </div>;
  }}</Loader>;
}

export function HostedAgentsPage() {
  const data = useApi<Hosted>('server');
  return (
    <>
      <PageHeader icon={SquareCode} title="Agents" description="Your own coding agents on this server. They work on the jobs you give them, on a copy of the repository, while your computer is off." />
      <Loader loaded={data}>{(d) => <div className="grid gap-4">
        <MyAgents d={d} reload={data.reload} />
        <Card><EmptyState icon={Laptop} title="Work with an agent side by side on your computer" action={<Button variant="outline" onClick={() => navigate('/server')}>Connect your computer</Button>}>Live sessions need your files and your tools, so they open in OneCrew OS on your own computer.</EmptyState></Card>
      </div>}</Loader>
    </>
  );
}

interface OnHere { name: string; title: string; cadence: string; state: string; elsewhere?: boolean; next?: number }
export function HostedJobsPage() {
  const data = useApi<Hosted>('server'), manages = data.data?.manages === true, roles = useApi<{ roles: OnHere[] }>(manages ? 'roles' : null);
  const on = roles.data?.roles.filter((r) => r.state === 'on' && !r.elsewhere) ?? [];
  return (
    <>
      <PageHeader icon={CalendarClock} title="Scheduled jobs" description="What runs by itself on this server: your own jobs, and the company's assistants." />
      <Loader loaded={data}>{(d) => <div className="grid gap-4">
        <MyJobs d={d} reload={data.reload} />
        {manages ? <Card className="overflow-hidden"><CardHeader><CardTitle>Assistants</CardTitle><CardDescription>Switched on for the company. Change them on the Assistants page.</CardDescription></CardHeader>
          {on.length ? <ul className="divide-y border-t">{on.map((r) => <li key={r.name} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm"><span className="min-w-0 flex-1 font-medium">{r.title}</span><span className="text-xs text-muted-foreground">{r.next ? `Next ${new Date(r.next).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : r.cadence}</span></li>)}</ul>
            : <EmptyState icon={CalendarClock} title="No assistant is on" action={<Button onClick={() => navigate('/roles')}>Choose assistants</Button>}>Turn one on and it works at its set times.</EmptyState>}</Card> : null}
      </div>}</Loader>
    </>
  );
}

export function HostedAgentRunsPage() {
  const data = useApi<{ allowed: boolean; why?: string; lines: string[] }>('my-runs');
  return (
    <>
      <PageHeader icon={Activity} title="Runs" description="What your own jobs did on this server, newest first." />
      <Loader loaded={data}>{(d) => !d.allowed ? <Notice tone="info">{d.why}</Notice> : <Card className="overflow-hidden">{d.lines.length ? <Listed items={d.lines} text={(l) => l} label="runs">{(shown) => <ul className="divide-y">{shown.map((l, i) => <li key={i} className="whitespace-pre-wrap break-words px-5 py-3 font-mono text-xs">{l}</li>)}</ul>}</Listed>
        : <EmptyState icon={Activity} title="None of your jobs has run yet" action={<Button onClick={() => navigate('/jobs')}><ExternalLink />Scheduled jobs</Button>}>Add a job, and what it did is listed here.</EmptyState>}</Card>}</Loader>
    </>
  );
}
