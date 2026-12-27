// Git, QA and Releases on a company server: what GitHub holds for the repositories the person's teams have. No code is
// here, so merging and reviewing open on GitHub, and running a project opens on a computer.
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { CircleDot, ExternalLink, FlaskConical, GitBranch, GitPullRequest, Laptop, Play, Plus, RotateCcw, Server, Rocket, SlidersHorizontal, Tag } from 'lucide-react';
import { can, useApi, when, type Loaded } from '../api.ts';
import { navigate, useLocation } from '../router.ts';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { Card } from '../components/ui/card.tsx';
import { NativeSelect } from '../components/ui/input.tsx';
import { EmptyState, Loader, Notice, PageHeader, StatCard, Stats } from '../components/app.tsx';
import { FormAction, type FormField } from '../components/forms.tsx';
import { PageTabs } from '../components/PageTabs.tsx';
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
  return <Frame icon={FlaskConical} title="Tests" description="Each pull request and each environment with how its test went, and every check GitHub runs.">{(repo) => <PageTabs key={repo.repo} label="What is tested" tabs={[
    { id: 'pulls', label: 'Pull requests', content: () => <PullQa repo={repo} /> },
    { id: 'environments', label: 'Environments', content: () => <Environments repo={repo} /> },
    { id: 'runs', label: 'Workflow runs', content: () => <ChecksOf repo={repo} /> },
  ]} />}</Frame>;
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

interface Releases { branch: string; /** Commits on the branch since the newest release, and the first of them. */ ahead?: number; changes?: string[]; releases: { id: number; tag: string; name: string; draft: boolean; prerelease: boolean; by: string; at: string; notes: string; url: string }[] }

function Publish({ repo, latest, branch, onDone }: { repo: Repo; latest?: string; branch: string; onDone: () => void }) {
  if (!repo.write || !can('github-release')) return null;
  return <FormAction action="github-release" extra={{ repo: repo.repo }} confirm variant="default" label="Publish a release" icon={Tag} title={`Publish a release of ${repo.repo}`} submit="Publish" onDone={onDone}
    description="GitHub tags the branch and writes the list of changes. If a workflow of the repository runs on a release, it starts."
    fields={[{ name: 'tag', label: 'Version', required: true, placeholder: 'v1.2.0', ...(latest ? { hint: `The latest is ${latest}` } : {}) }, { name: 'branch', label: 'From branch', required: true, value: branch }, { name: 'notes', label: 'Notes', kind: 'area', hint: 'Put above the list of changes' }, { name: 'prerelease', label: 'Pre-release', kind: 'check', hint: 'Marked as not ready for everyone', value: false }]} />;
}
const kindOf = (x: { draft: boolean; prerelease: boolean }) => (x.draft ? <Badge variant="secondary">Draft</Badge> : x.prerelease ? <Badge variant="warning">Pre-release</Badge> : <Badge variant="success">Released</Badge>);

interface Deployments { problem?: string; environments: { name: string; approval: boolean; last?: { ref: string; state: string; at: string; by: string; url?: string }; test?: { state: string; said: string; at: string; url: string } }[] }
interface Arranged { branch: string; testing: boolean; deploying: boolean; environments: { name: string; urls: Record<string, string>; tests: string; only?: string; approval: boolean; deploys: boolean }[] }
const DEPLOYED: Record<string, { text: string; tone: 'success' | 'destructive' | 'warning' | 'secondary' }> = {
  success: { text: 'Live', tone: 'success' }, failure: { text: 'Failed', tone: 'destructive' }, error: { text: 'Failed', tone: 'destructive' }, inactive: { text: 'Replaced', tone: 'secondary' },
  in_progress: { text: 'Deploying', tone: 'warning' }, queued: { text: 'Waiting', tone: 'warning' }, pending: { text: 'Waiting', tone: 'warning' }, waiting: { text: 'Waiting for approval', tone: 'warning' },
};

const placeForm = (e?: Arranged['environments'][number]): FormField[] => [
  ...(e ? [] : [{ name: 'name', label: 'Name', required: true, placeholder: 'staging', hint: 'dev, test, staging, production or your own, in lowercase' }]),
  { name: 'url', label: 'Its address', value: e ? Object.values(e.urls)[0] ?? '' : '', required: !e, placeholder: 'https://staging.acme.com' },
  { name: 'tests', label: 'What is tested there', value: e?.tests ?? 'tag:smoke', hint: 'Cases by name, tag:<tag> or all. They run after each deployment and when you press Test' },
  { name: 'only', label: 'Only tests tagged', value: e?.only ?? '', hint: 'Needed for production: the tag of the cases that are safe where real people are' },
  { name: 'deploy', label: 'Deploy command, when GitHub deploys it', placeholder: 'npm run deploy:staging', hint: e?.deploys ? 'Empty keeps the one it has' : 'Leave empty if Vercel, Netlify or your own workflow deploys it' },
  { name: 'approval', label: 'Needs a person\'s go', kind: 'check', value: e?.approval ?? false },
];

/** Where the app runs, what was deployed there, how its test went, and doing either again. */
function Environments({ repo }: { repo: Repo }) {
  const q = encodeURIComponent(repo.repo), places = useApi<Deployments>(`github-deployments?repo=${q}`), set = useApi<Arranged>(`github-places?repo=${q}`), again = () => { places.reload(); set.reload(); };
  return <Loader loaded={places}>{({ environments, problem }) => <Loader loaded={set}>{(a) => {
    const names = [...new Set([...a.environments.map((e) => e.name), ...environments.map((e) => e.name.toLowerCase())])];
    return <>
      {problem ? <Notice>{problem}</Notice> : null}
      <div className="flex flex-wrap items-center gap-2"><p className="min-w-48 flex-1 text-sm text-muted-foreground">Each place your app runs, from dev to production. Tests run there on GitHub Actions, after a deployment or when you ask.</p>
        {repo.write && can('github-place') ? <FormAction action="github-place" extra={{ repo: repo.repo }} confirm label="Add an environment" icon={Plus} title={`Add an environment of ${repo.repo}`} submit="Open the pull request" onDone={again} description="It is kept in the repository, so this opens a pull request. It counts when that is merged." fields={placeForm()} /> : null}</div>
      <List title="Environments" icon={Server} none="No environment is known yet. Add dev, staging or production, and it can be tested and deployed from here." items={names} text={(n) => n}>{(n) => {
        const e = a.environments.find((x) => x.name === n), g = environments.find((x) => x.name.toLowerCase() === n), url = g?.last?.url ?? Object.values(e?.urls ?? {})[0];
        const s = g?.last ? DEPLOYED[g.last.state] ?? { text: g.last.state, tone: 'secondary' as const } : { text: 'Nothing deployed', tone: 'secondary' as const }, t = g?.test;
        return <Line key={n} main={url ? <a href={url} target="_blank" rel="noreferrer" className="font-medium hover:underline">{n}<span className="sr-only"> (opens another site)</span></a> : <span className="font-medium">{n}</span>}
          note={<>{g?.last ? `${g.last.ref} · ${when(g.last.at)}${g.last.by ? ` by ${g.last.by}` : ''}` : 'GitHub was told of no deployment'}{e ? ` · tests ${e.tests}` : ' · no tests arranged'}{g?.approval ? ' · needs an approval on GitHub' : e?.approval ? ' · needs a person\'s go' : ''}{t ? <><br />Tested {when(t.at)}: {t.said}</> : null}</>}
          side={<><Badge variant={s.tone}>{s.text}</Badge>{t ? <a href={t.url} target="_blank" rel="noreferrer"><Badge variant={testOf(t.state).tone}>{t.state === 'success' ? 'Tests passed' : testOf(t.state).text}</Badge></a> : null}
            {e && a.testing && repo.write && can('github-place-test') ? <FormAction action="github-place-test" extra={{ repo: repo.repo, environment: n }} label="Test" size="sm" icon={Play} title={`Test ${n} now?`} submit="Test it" description="The cases are carried out on the running app, on GitHub Actions." fields={[{ name: 'cases', label: 'Which cases', value: e.tests, hint: 'Names, tag:<tag> or all' }]} onDone={again} /> : null}
            {e?.deploys && a.deploying && repo.write && can('github-deploy') ? <FormAction action="github-deploy" extra={{ repo: repo.repo, environment: n }} confirm label="Deploy" size="sm" icon={Rocket} title={`Deploy to ${n}?`} submit="Deploy it" onDone={again} description="GitHub Actions runs the repository's own deploy command."
              fields={[{ name: 'branch', label: 'Branch or tag', required: true, value: a.branch }, ...(a.testing ? [{ name: 'test', label: 'Test it when it is there', kind: 'check' as const, value: true }] : []), ...(e.approval ? [{ name: 'reason', label: 'Why it is ready', kind: 'area' as const, required: true, hint: 'Your go, kept on the commit with your name' }] : [])]} /> : null}
            {repo.write && can('github-place') ? <FormAction action="github-place" extra={{ repo: repo.repo, name: n }} confirm label={e ? 'Change' : 'Set up tests'} size="sm" variant="ghost" icon={SlidersHorizontal} title={`${n} of ${repo.repo}`} submit="Open the pull request" onDone={again} description="It opens a pull request, and counts when that is merged." fields={placeForm(e ?? { name: n, urls: url ? { app: url } : {}, tests: 'tag:smoke', approval: false, deploys: false })} /> : null}</>} />;
      }}</List>
      {!a.testing && a.environments.length ? <Notice tone="info">Tests on environments start when the pull request that sets them up is merged.</Notice> : null}
    </>;
  }}</Loader>}</Loader>;
}

interface AllReleased { repos: { repo: string; url?: string; archived?: boolean; count?: number; tag?: string; tags?: number; problem?: string; releases: { tag: string; name: string; url: string; at: string; by: string; draft: boolean; prerelease: boolean }[] }[] }
/** Every repository's releases together, so nothing has to be chosen before there is something to see. */
function EveryRelease() {
  const data = useApi<AllReleased>('github-released'), open = (r: string, tab = 'releases') => navigate(`/pipeline?repo=${encodeURIComponent(r)}&tab=${tab}`);
  return <><PageHeader icon={Rocket} title="Releases" description="What was released, across every repository you have. Choose one for its environments, its notes and publishing the next one." />
    <Loader loaded={data}>{({ repos }) => {
      const latest = repos.flatMap((r) => r.releases.map((x) => ({ ...x, repo: r.repo }))).sort((a, b) => b.at.localeCompare(a.at)), month = Date.now() - 30 * 86_400_000, never = repos.filter((r) => !r.problem && !r.archived && !r.releases.length);
      if (!repos.length) return <Card><EmptyState icon={Rocket} title="No repository is open to you yet">Your repositories come from your GitHub teams. A company owner reads them with Sync with GitHub on the People page.</EmptyState></Card>;
      return <>
        <Stats><StatCard label="Repositories" value={repos.length} icon={GitBranch} /><StatCard label="Released in 30 days" value={latest.filter((x) => !x.draft && Date.parse(x.at) > month).length} tone="success" /><StatCard label="Drafts to publish" value={latest.filter((x) => x.draft).length} /><StatCard label="Never released" value={never.length} /></Stats>
        <PageTabs label="Releases" param="show" tabs={[
          { id: 'repositories', label: 'Repositories', content: () => <List title="Repositories" icon={GitBranch} none="None." items={repos} text={(r) => `${r.repo} ${r.releases[0]?.tag ?? ''}`} filter={{ label: 'State', of: (r) => (r.problem ? 'Cannot be read' : r.archived ? 'Archived' : r.releases.length ? 'Released' : 'Never released') }}>{(r) => { const x = r.releases[0]; return <Line key={r.repo}
            main={<button type="button" className="cursor-pointer text-left font-medium hover:underline" onClick={() => open(r.repo)}>{r.repo}</button>}
            note={r.problem ?? (x ? `${x.name === x.tag ? x.tag : `${x.name} (${x.tag})`}, ${when(x.at)}${x.by ? ` by ${x.by}` : ''}${r.count && r.count > 1 ? ` · ${r.count} releases` : ''}` : r.tag ? `No release on GitHub yet. ${r.tags} tag${r.tags === 1 ? '' : 's'}, the newest ${r.tag}` : 'Nothing released yet')}
            side={<>{r.problem ? <Badge variant="warning">Cannot be read</Badge> : r.archived ? <Badge variant="secondary">Archived</Badge> : null}<Button size="sm" variant="outline" onClick={() => open(r.repo)}>Releases</Button><Button size="sm" variant="ghost" onClick={() => open(r.repo, 'environments')}>Environments</Button></>} />; }}</List> },
          { id: 'latest', label: 'Newest first', content: () => <List title="Newest releases" icon={Tag} none="Nothing has been released yet. Choose a repository to publish the first one." items={latest} text={(x) => `${x.repo} ${x.tag} ${x.name} ${x.by}`} filter={{ label: 'Repository', of: (x) => x.repo }}>{(x) => <Line key={x.repo + x.tag + x.at} main={<Out href={x.url}>{x.repo.split('/')[1]} {x.tag}</Out>} note={`${x.name === x.tag ? '' : `${x.name} · `}${when(x.at)}${x.by ? ` by ${x.by}` : ''}`} side={kindOf(x)} />}</List> },
        ]} /></>;
    }}</Loader></>;
}
export function GitHubPipelinePage() {
  if (!useLocation().query.get('repo')) return <EveryRelease />;
  return <Frame icon={Rocket} title="Releases" description="What each environment runs, what was released, and publishing the next one." actions={() => <Button variant="outline" onClick={() => navigate('/pipeline')}>All repositories</Button>}>{(repo) => <PipelineOf key={repo.repo} repo={repo} />}</Frame>;
}
function PipelineOf({ repo }: { repo: Repo }) {
  const q = encodeURIComponent(repo.repo);
  const releases = useApi<Releases>(`github-releases?repo=${q}`);
  const mine = useApi<{ remote?: { computers: { id: string; name: string }[] } }>('pipeline').data?.remote?.computers ?? [];
  return <>
    <div className="mb-4 flex flex-wrap gap-2">
      {releases.data ? <Publish repo={repo} branch={releases.data.branch} onDone={releases.reload} {...(releases.data.releases[0] ? { latest: releases.data.releases[0].tag } : {})} /> : null}
      <Button variant="outline" onClick={() => navigate(`/qa?repo=${q}&tab=runs`)}><FlaskConical />Workflow runs</Button>
      {mine.map((c) => <Button key={c.id} variant="outline" onClick={() => navigate(`/pipeline?computer=${encodeURIComponent(c.id)}`)}><Laptop />On {c.name}</Button>)}
    </div>
    <PageTabs label="Parts of a release" tabs={[
      { id: 'environments', label: 'Environments', content: () => <Environments repo={repo} /> },
      { id: 'releases', label: 'Releases', content: () => <Loader loaded={releases}>{(d) => <>{d.ahead ? <Card className="mb-6"><details className="px-5 py-3 text-sm"><summary className="cursor-pointer font-medium">{d.ahead} change{d.ahead === 1 ? '' : 's'} on {d.branch} not released yet</summary><ul className="mt-2 grid gap-1 text-muted-foreground">{(d.changes ?? []).map((c, i) => <li key={i} className="break-words">{c}</li>)}</ul></details></Card> : null}<List title="Releases" icon={Tag} none="Nothing has been released yet." items={d.releases} text={(x) => `${x.name} ${x.tag} ${x.by} ${x.notes}`}>{(x) => <Line key={x.id} main={<Out href={x.url}>{x.name}</Out>}
      note={<>{x.tag} · {x.by} · {when(x.at)}{x.notes ? <details className="mt-1"><summary className="cursor-pointer">Notes</summary><pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap font-sans">{x.notes}</pre></details> : null}</>} side={kindOf(x)} />}</List></>}</Loader> },
    ]} />
  </>;
}
