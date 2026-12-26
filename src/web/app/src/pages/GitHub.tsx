// Git, QA and Releases on a company server: what GitHub holds for the repositories the person's teams have. No code is
// here, so merging and reviewing open on GitHub, and running a project opens on a computer.
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { CircleDot, ExternalLink, FlaskConical, GitBranch, GitPullRequest, Laptop, Play, Plus, RotateCcw, Server, Rocket, Tag } from 'lucide-react';
import { can, useApi, when, type Loaded } from '../api.ts';
import { navigate, useLocation } from '../router.ts';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card } from '../components/ui/card.tsx';
import { NativeSelect } from '../components/ui/input.tsx';
import { EmptyState, Loader, PageHeader } from '../components/app.tsx';
import { FormAction } from '../components/forms.tsx';
import { Listed, type Filter } from '../components/list.tsx';

export interface Repo { repo: string; write: boolean }
const KEPT = 'onecrew.github.repo';

/** The repository chosen, kept between the three pages and visits. */
function useRepo(): { repos: Loaded<{ repos: Repo[] }>; repo: Repo | undefined; choose: (r: string) => void } {
  const repos = useApi<{ repos: Repo[] }>('github-repos');
  const { path, query } = useLocation();
  const all = repos.data?.repos ?? [];
  const asked = query.get('repo') ?? localStorage.getItem(KEPT) ?? '';
  const repo = all.find((r) => r.repo === asked) ?? all[0];
  useEffect(() => { if (repo) localStorage.setItem(KEPT, repo.repo); }, [repo]);
  return { repos, repo, choose: (r) => navigate(`${path}?repo=${encodeURIComponent(r)}`) };
}

function Choose({ all, repo, choose }: { all: Repo[]; repo: Repo; choose: (r: string) => void }) {
  return <NativeSelect aria-label="Repository" className="w-auto max-w-full" value={repo.repo} onChange={(e) => choose(e.target.value)}>{all.map((r) => <option key={r.repo} value={r.repo}>{r.repo}</option>)}</NativeSelect>;
}

const Out = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} target="_blank" rel="noreferrer" className="font-medium hover:underline">{children}<span className="sr-only"> (opens GitHub)</span></a>;

function List<T>({ title, icon: Icon, none, items, text, filter, children }: { title: string; icon: typeof Tag; none: string; items: readonly T[]; text: (x: T) => string; filter?: Filter<T>; children: (x: T) => ReactNode }) {
  return (
    <Card className="mb-6 overflow-hidden">
      <h2 className="flex items-center gap-2 border-b px-5 py-3 font-medium"><Icon className="size-4 text-muted-foreground" aria-hidden />{title}<Badge variant="secondary" className="ml-auto">{items.length}</Badge></h2>
      {items.length ? <Listed items={items} text={text} label={title.toLowerCase()} {...(filter ? { filter } : {})}>{(shown) => <ul className="divide-y">{shown.map(children)}</ul>}</Listed> : <p className="px-5 py-4 text-sm text-muted-foreground">{none}</p>}
    </Card>
  );
}
const Line = ({ main, note, side }: { main: ReactNode; note: ReactNode; side?: ReactNode }) => (
  <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3"><div className="min-w-0 flex-1"><div className="break-words">{main}</div><p className="text-xs text-muted-foreground">{note}</p></div>{side}</li>
);

export function Frame({ title, description, icon, actions, children }: { title: string; description: string; icon: typeof Tag; actions?: (repo: Repo) => ReactNode; children: (repo: Repo) => ReactNode }) {
  const { repos, repo, choose } = useRepo();
  return (
    <>
      <PageHeader icon={icon} title={title} description={description} {...(repo ? { actions: <><Choose all={repos.data!.repos} repo={repo} choose={choose} />{actions?.(repo)}</> } : {})} />
      <Loader loaded={repos}>{() => (repo ? children(repo)
        : <Card><EmptyState icon={GitBranch} title="No repository is open to you yet">Your repositories come from your GitHub teams. A company owner reads them with Sync with GitHub on the People page.</EmptyState></Card>)}</Loader>
    </>
  );
}

const ISSUE_KINDS = [{ value: '', label: 'Not set' }, { value: 'bug', label: 'Bug' }, { value: 'improvement', label: 'Improvement' }, { value: 'gap', label: 'Something missing' }, { value: 'feature', label: 'Feature' }, { value: 'task', label: 'Task' }];

interface Work { pulls: { number: number; title: string; by: string; draft: boolean; from: string; into: string; at: string; url: string }[]; issues: { number: number; title: string; by: string; labels: string[]; at: string; url: string }[] }

export function GitHubGitPage() {
  return <Frame icon={GitBranch} title="Pull requests" description="Open pull requests and issues. Review and merge on GitHub, under your own account.">{(repo) => <WorkOf key={repo.repo} repo={repo} />}</Frame>;
}
function WorkOf({ repo }: { repo: Repo }) {
  const data = useApi<Work>(`github-work?repo=${encodeURIComponent(repo.repo)}`);
  return (
    <Loader loaded={data}>{({ pulls, issues }) => <>
      <div className="mb-4 flex flex-wrap gap-2">
        {repo.write && can('github-issue') ? <FormAction action="github-issue" extra={{ repo: repo.repo }} label="New issue" icon={Plus} title={`New issue in ${repo.repo}`} submit="Open the issue" onDone={data.reload}
          fields={[{ name: 'type', label: 'Kind', kind: 'select', options: ISSUE_KINDS, hint: 'Filed with the issue type or label the repository has for it' }, { name: 'title', label: 'Title', required: true }, { name: 'body', label: 'What is it about', kind: 'area' }]} /> : null}
        <Button variant="outline" asChild><a href={`https://github.com/${repo.repo}/tree/HEAD`} target="_blank" rel="noreferrer"><ExternalLink />Browse the code</a></Button>
        <Button variant="outline" asChild><a href={`https://github.dev/${repo.repo}`} target="_blank" rel="noreferrer"><ExternalLink />Edit in the browser</a></Button>
      </div>
      <List title="Pull requests" icon={GitPullRequest} none="No pull request is open." items={pulls} text={(x) => `#${x.number} ${x.title} ${x.by} ${x.from} ${x.into}`} filter={{ label: 'By', of: (x) => x.by }}>{(x) => <Line key={x.number} main={<Out href={x.url}>{x.title}</Out>} note={`#${x.number} by ${x.by}, ${x.from} into ${x.into} · ${when(x.at)}`} side={x.draft ? <Badge variant="secondary">Draft</Badge> : null} />}</List>
      <List title="Issues" icon={CircleDot} none="No issue is open." items={issues} text={(x) => `#${x.number} ${x.title} ${x.by} ${x.labels.join(' ')}`} filter={{ label: 'By', of: (x) => x.by }}>{(x) => <Line key={x.number} main={<Out href={x.url}>{x.title}</Out>} note={`#${x.number} by ${x.by} · ${when(x.at)}`} side={<span className="flex flex-wrap gap-1">{x.labels.map((l) => <Badge key={l} variant="outline">{l}</Badge>)}</span>} />}</List>
    </>}</Loader>
  );
}

interface Checks { branch: string; runs: { id: number; name: string; title: string; branch: string; state: string; at: string; url: string }[]; workflows: { id: number; name: string }[] }
const STATE: Record<string, { text: string; tone: 'success' | 'destructive' | 'warning' | 'secondary' }> = {
  success: { text: 'Passed', tone: 'success' }, failure: { text: 'Failed', tone: 'destructive' }, timed_out: { text: 'Timed out', tone: 'destructive' }, startup_failure: { text: 'Did not start', tone: 'destructive' },
  cancelled: { text: 'Cancelled', tone: 'secondary' }, skipped: { text: 'Skipped', tone: 'secondary' }, in_progress: { text: 'Running', tone: 'warning' }, queued: { text: 'Waiting', tone: 'warning' }, action_required: { text: 'Needs approval on GitHub', tone: 'warning' },
};

function StartWorkflow({ repo, data, onDone }: { repo: Repo; data: Checks; onDone: () => void }) {
  if (!repo.write || !can('github-workflow') || !data.workflows.length) return null;
  return <div><FormAction action="github-workflow" extra={{ repo: repo.repo }} confirm label="Run a workflow" icon={Play} title={`Run a workflow of ${repo.repo}`} submit="Run it" onDone={onDone}
    description="It runs on GitHub, as it would from the Actions page. A workflow that deploys will deploy."
    fields={[{ name: 'workflow', label: 'Workflow', kind: 'select', options: data.workflows.map((w) => ({ value: String(w.id), label: w.name })), required: true }, { name: 'branch', label: 'Branch', required: true, value: data.branch }]} /></div>;
}

export function GitHubQaPage() {
  return <Frame icon={FlaskConical} title="Tests" description="Each open pull request with how its test went, and every check GitHub runs.">{(repo) => <div key={repo.repo}><PullQa repo={repo} /><ChecksOf repo={repo} /></div>}</Frame>;
}

interface PullQaData { on: boolean; secrets: string; pulls: { number: number; title: string; by: string; draft: boolean; fork: boolean; at: string; url: string; state?: string; said?: string; tested?: string; run?: string }[] }
const TESTED: Record<string, { text: string; tone: 'success' | 'destructive' | 'warning' | 'secondary' | 'info' }> = { success: { text: 'Passed', tone: 'success' }, failure: { text: 'Failed', tone: 'destructive' }, error: { text: 'Could not run', tone: 'warning' }, pending: { text: 'Testing now', tone: 'info' } };
const testOf = (s?: string) => TESTED[s ?? ''] ?? { text: 'Not tested yet', tone: 'secondary' as const };

/** What the test noticed, each ready to be filed. Read when it is opened. */
function Noticed({ repo, pull }: { repo: Repo; pull: number }) {
  const data = useApi<{ found: { type: string; title: string; body: string }[] }>(`github-qa-found?repo=${encodeURIComponent(repo.repo)}&pull=${pull}`);
  return <Loader loaded={data}>{({ found }) => (found.length ? <ul className="divide-y rounded-lg border text-sm">{found.map((f) => (
    <li key={f.title} className="flex flex-wrap items-center gap-3 px-3 py-2.5"><Badge>{ISSUE_KINDS.find((k) => k.value === f.type)?.label ?? f.type}</Badge><span className="min-w-0 flex-1 break-words">{f.title}</span>
      {repo.write && can('github-issue') ? <FormAction action="github-issue" extra={{ repo: repo.repo }} label="Create issue" icon={Plus} size="sm" title={`New issue in ${repo.repo}`} submit="Open the issue" fields={[{ name: 'type', label: 'Kind', kind: 'select', options: ISSUE_KINDS, value: f.type }, { name: 'title', label: 'Title', required: true, value: f.title }, { name: 'body', label: 'What is it about', kind: 'area', value: f.body }]} /> : null}</li>))}</ul>
    : <p className="text-sm text-muted-foreground">Nothing to file.</p>)}</Loader>;
}
function PullQa({ repo }: { repo: Repo }) {
  const data = useApi<PullQaData>(`github-qa?repo=${encodeURIComponent(repo.repo)}`), [open, setOpen] = useState(0);
  return (
    <Loader loaded={data}>{(d) => <>
      {d.on ? null : <Card className="mb-6 grid gap-3 p-5"><div><h2 className="font-medium">Test every pull request by itself</h2><p className="text-sm text-muted-foreground">OneCrew uses the app like a tester would and writes the result on each pull request and its issue. Turning it on opens a pull request in {repo.repo}; it starts when that is merged.</p></div>
        {repo.write && can('github-qa-setup') ? <div className="flex flex-wrap gap-2"><FormAction action="github-qa-setup" extra={{ repo: repo.repo }} confirm variant="default" label="Turn it on" icon={FlaskConical} title={`Test every pull request of ${repo.repo}`} submit="Open the pull request" onDone={data.reload}
          description="If the repository already has .onecrew/qa.json, leave these empty: what stands there is used."
          fields={[{ name: 'install', label: 'What installs it', placeholder: 'npm ci' }, { name: 'start', label: 'What starts it', placeholder: 'npm run dev' }, { name: 'url', label: 'The address it then answers at', placeholder: 'http://localhost:3000' }]} />
          <Button variant="outline" asChild><a href={d.secrets} target="_blank" rel="noreferrer"><ExternalLink />Add its secrets</a></Button></div> : <p className="text-sm text-muted-foreground">Someone who may change this repository can turn it on.</p>}</Card>}
      <List title="Pull requests" icon={GitPullRequest} none="No pull request is open." items={d.pulls} text={(x) => `#${x.number} ${x.title} ${x.by} ${x.said ?? ''}`} filter={{ label: 'Result', of: (x) => testOf(x.state).text }}>{(x) => <Fragment key={x.number}>
        <Line main={<Out href={x.url}>{x.title}</Out>} note={`#${x.number} by ${x.by}${x.said ? ` · ${x.said}` : ''}${x.tested ? ` · ${when(x.tested)}` : ''}`} side={<><Badge variant={testOf(x.state).tone}>{testOf(x.state).text}</Badge>
          {x.run ? <Button size="sm" variant="outline" asChild><a href={x.run} target="_blank" rel="noreferrer"><ExternalLink />Its run</a></Button> : null}
          {x.state && x.state !== 'pending' ? <Button size="sm" variant="outline" aria-expanded={open === x.number} onClick={() => setOpen(open === x.number ? 0 : x.number)}>What it noticed</Button> : null}
          {d.on && !x.fork && repo.write && can('github-qa-test') ? <FormAction action="github-qa-test" extra={{ repo: repo.repo, pull: x.number }} label="Test" size="sm" icon={Play} title={`Test #${x.number} now?`} submit="Test it" description="It runs on GitHub Actions." fields={[]} onDone={data.reload} /> : null}</>} />
        {open === x.number ? <li className="px-5 pb-4"><Noticed repo={repo} pull={x.number} /></li> : null}</Fragment>}</List>
    </>}</Loader>
  );
}
function Runs({ d, repo, reload }: { d: Checks; repo: Repo; reload: () => void }) {
  return (
    <List title="Latest runs" icon={FlaskConical} none="This repository has no workflow runs yet." items={d.runs} text={(x) => `${x.title} ${x.name} ${x.branch} ${STATE[x.state]?.text ?? x.state}`} filter={{ label: 'Result', of: (x) => x.state, name: (s) => STATE[s]?.text ?? s }}>{(x) => {
      const s = STATE[x.state] ?? { text: x.state, tone: 'secondary' as const };
      return <Line key={x.id} main={<Out href={x.url}>{x.title || x.name}</Out>} note={`${x.name} on ${x.branch} · ${when(x.at)}`} side={<><Badge variant={s.tone}>{s.text}</Badge>
        {x.state === 'failure' && repo.write && can('github-rerun') ? <FormAction action="github-rerun" extra={{ repo: repo.repo, run: x.id }} confirm label="Run failed jobs again" size="sm" icon={RotateCcw} title="Run the failed jobs again?" submit="Run again" description={`${x.name} on ${x.branch}. A job that deploys will deploy.`} onDone={reload} fields={[]} /> : null}</>} />;
    }}</List>
  );
}

function ChecksOf({ repo }: { repo: Repo }) {
  const data = useApi<Checks>(`github-checks?repo=${encodeURIComponent(repo.repo)}`);
  return (
    <Loader loaded={data}>{(d) => <>
      <div className="mb-4"><StartWorkflow repo={repo} data={d} onDone={data.reload} /></div>
      <Runs d={d} repo={repo} reload={data.reload} />
    </>}</Loader>
  );
}

interface Releases { branch: string; releases: { id: number; tag: string; name: string; draft: boolean; prerelease: boolean; by: string; at: string; notes: string; url: string }[] }

function Publish({ repo, latest, branch, onDone }: { repo: Repo; latest?: string; branch: string; onDone: () => void }) {
  if (!repo.write || !can('github-release')) return null;
  return <FormAction action="github-release" extra={{ repo: repo.repo }} confirm variant="default" label="Publish a release" icon={Tag} title={`Publish a release of ${repo.repo}`} submit="Publish" onDone={onDone}
    description="GitHub tags the branch and writes the list of changes. If a workflow of the repository runs on a release, it starts."
    fields={[{ name: 'tag', label: 'Version', required: true, placeholder: 'v1.2.0', ...(latest ? { hint: `The latest is ${latest}` } : {}) }, { name: 'branch', label: 'From branch', required: true, value: branch }, { name: 'notes', label: 'Notes', kind: 'area', hint: 'Put above the list of changes' }, { name: 'prerelease', label: 'Pre-release', kind: 'check', hint: 'Marked as not ready for everyone', value: false }]} />;
}
const kindOf = (x: Releases['releases'][number]) => (x.draft ? <Badge variant="secondary">Draft</Badge> : x.prerelease ? <Badge variant="warning">Pre-release</Badge> : <Badge variant="success">Released</Badge>);

interface Deployments { environments: { name: string; approval: boolean; last?: { ref: string; state: string; at: string; by: string; url?: string } }[] }
const DEPLOYED: Record<string, { text: string; tone: 'success' | 'destructive' | 'warning' | 'secondary' }> = {
  success: { text: 'Live', tone: 'success' }, failure: { text: 'Failed', tone: 'destructive' }, error: { text: 'Failed', tone: 'destructive' }, inactive: { text: 'Replaced', tone: 'secondary' },
  in_progress: { text: 'Deploying', tone: 'warning' }, queued: { text: 'Waiting', tone: 'warning' }, pending: { text: 'Waiting', tone: 'warning' }, waiting: { text: 'Waiting for approval', tone: 'warning' },
};

export function GitHubPipelinePage() {
  return <Frame icon={Rocket} title="Releases" description="What each environment runs, what was released, and publishing the next one.">{(repo) => <PipelineOf key={repo.repo} repo={repo} />}</Frame>;
}
function PipelineOf({ repo }: { repo: Repo }) {
  const q = encodeURIComponent(repo.repo);
  const places = useApi<Deployments>(`github-deployments?repo=${q}`), releases = useApi<Releases>(`github-releases?repo=${q}`);
  const mine = useApi<{ remote?: { computers: { id: string; name: string }[] } }>('pipeline').data?.remote?.computers ?? [];
  return <>
    <div className="mb-4 flex flex-wrap gap-2">
      {releases.data ? <Publish repo={repo} branch={releases.data.branch} onDone={() => { releases.reload(); places.reload(); }} {...(releases.data.releases[0] ? { latest: releases.data.releases[0].tag } : {})} /> : null}
      <Button variant="outline" onClick={() => navigate(`/qa?repo=${q}`)}><FlaskConical />Workflow runs</Button>
      {mine.map((c) => <Button key={c.id} variant="outline" onClick={() => navigate(`/pipeline?computer=${encodeURIComponent(c.id)}`)}><Laptop />On {c.name}</Button>)}
    </div>
    <Loader loaded={places}>{({ environments }) => <List title="Environments" icon={Server} none="GitHub knows no environment of this repository yet. A workflow job that names an environment makes one." items={environments} text={(e) => e.name}>{(e) => {
      const s = e.last ? DEPLOYED[e.last.state] ?? { text: e.last.state, tone: 'secondary' as const } : { text: 'Nothing deployed', tone: 'secondary' as const };
      return <Line key={e.name} main={e.last?.url ? <a href={e.last.url} target="_blank" rel="noreferrer" className="font-medium hover:underline">{e.name}</a> : <span className="font-medium">{e.name}</span>}
        note={<>{e.last ? `${e.last.ref} · ${when(e.last.at)}${e.last.by ? ` by ${e.last.by}` : ''}` : 'No deployment yet'}{e.approval ? ' · needs an approval on GitHub' : ''}</>} side={<Badge variant={s.tone}>{s.text}</Badge>} />;
    }}</List>}</Loader>
    <Loader loaded={releases}>{(d) => <List title="Releases" icon={Tag} none="Nothing has been released yet." items={d.releases} text={(x) => `${x.name} ${x.tag} ${x.by} ${x.notes}`}>{(x) => <Line key={x.id} main={<Out href={x.url}>{x.name}</Out>}
      note={<>{x.tag} · {x.by} · {when(x.at)}{x.notes ? <details className="mt-1"><summary className="cursor-pointer">Notes</summary><pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap font-sans">{x.notes}</pre></details> : null}</>} side={kindOf(x)} />}</List>}</Loader>
  </>;
}
