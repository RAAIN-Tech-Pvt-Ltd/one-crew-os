import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { CircleAlert, Laptop, LogIn } from 'lucide-react';
import { Shell } from './components/Shell.tsx';
import { EmptyState, LoadingState, openCompany, PageBoundary } from './components/app.tsx';
import { Button } from './components/ui/button.tsx';
import { MOVED, pageFor } from './pages.ts';
import { InboxPage } from './pages/Inbox.tsx';

// Pages other than the Inbox load when first opened, so the app starts fast.
const company = () => import('./pages/Company.tsx');
const work = () => import('./pages/Work.tsx');
const engineering = () => import('./pages/Engineering.tsx');
const jobs = () => import('./pages/Jobs.tsx');
const JobsPage = lazy(() => jobs().then((m) => ({ default: m.JobsPage })));
const AgentRunsPage = lazy(() => jobs().then((m) => ({ default: m.AgentRunsPage })));
const PullsPage = lazy(() => engineering().then((m) => ({ default: m.PullsPage })));
const PeoplePage = lazy(() => company().then((m) => ({ default: m.PeoplePage })));
const DecisionsPage = lazy(() => company().then((m) => ({ default: m.DecisionsPage })));
const BriefingsPage = lazy(() => company().then((m) => ({ default: m.BriefingsPage })));
const RolesPage = lazy(() => company().then((m) => ({ default: m.RolesPage })));
const RunsPage = lazy(() => company().then((m) => ({ default: m.RunsPage })));
const ConnectionsPage = lazy(() => company().then((m) => ({ default: m.ConnectionsPage })));
const ProjectsPage = lazy(() => work().then((m) => ({ default: m.ProjectsPage })));
const WorkPage = lazy(() => work().then((m) => ({ default: m.WorkPage })));
const AgentsPage = lazy(() => work().then((m) => ({ default: m.AgentsPage })));
const GitPage = lazy(() => engineering().then((m) => ({ default: m.GitPage })));
const QualityPage = lazy(() => engineering().then((m) => ({ default: m.QualityPage })));
const ModelsPage = lazy(() => import('./pages/Models.tsx').then((m) => ({ default: m.ModelsPage })));
const QaPage = lazy(() => import('./pages/Qa.tsx').then((m) => ({ default: m.QaPage })));
const PostsPage = lazy(() => import('./pages/Posts.tsx').then((m) => ({ default: m.PostsPage })));
const SetupPage = lazy(() => import('./pages/Setup.tsx').then((m) => ({ default: m.SetupPage })));
const SettingsPage = lazy(() => import('./pages/Settings.tsx').then((m) => ({ default: m.SettingsPage })));
const PipelinePage = lazy(() => import('./pages/Pipeline.tsx').then((m) => ({ default: m.PipelinePage })));
const onServer = () => import('./pages/OnServer.tsx');
const HostedProjectsPage = lazy(() => onServer().then((m) => ({ default: m.HostedProjectsPage })));
const HostedQualityPage = lazy(() => onServer().then((m) => ({ default: m.HostedQualityPage })));
const HostedJobsPage = lazy(() => onServer().then((m) => ({ default: m.HostedJobsPage })));
const ConversationsPage = lazy(() => import('./pages/Conversations.tsx').then((m) => ({ default: m.ConversationsPage })));
const HostedAgentRunsPage = lazy(() => onServer().then((m) => ({ default: m.HostedAgentRunsPage })));
const ServerPage = lazy(() => import('./pages/Server.tsx').then((m) => ({ default: m.ServerPage })));
const AccessPage = lazy(() => import('./pages/Access.tsx').then((m) => ({ default: m.AccessPage })));
const DocumentsPage = lazy(() => import('./pages/Documents.tsx').then((m) => ({ default: m.DocumentsPage })));
const github = () => import('./pages/GitHub.tsx');
const GitHubGitPage = lazy(() => github().then((m) => ({ default: m.GitHubGitPage })));
const GitHubQaPage = lazy(() => github().then((m) => ({ default: m.GitHubQaPage })));
const GitHubPipelinePage = lazy(() => github().then((m) => ({ default: m.GitHubPipelinePage })));
const FirstSetup = lazy(() => import('./pages/FirstSetup.tsx').then((m) => ({ default: m.FirstSetup })));
import { navigate, useLocation } from './router.ts';
import { type ApiError, GONE, onHost, session, via, type CompanySwitch, type HostInfo } from './api.ts';
import type { WhereBadge } from '../../../core/places.ts';

export const ROUTES: Record<string, () => ReactNode> = {
  '/inbox': () => <InboxPage />, '/people': () => <PeoplePage />, '/access': () => <AccessPage />, '/documents': () => <DocumentsPage />, '/decisions': () => <DecisionsPage />, '/briefings': () => <BriefingsPage />,
  '/roles': () => <RolesPage />, '/runs': () => <RunsPage />, '/posts': () => <PostsPage />, '/qa': () => (onHost ? <GitHubQaPage /> : <QaPage />), '/connections': () => <ConnectionsPage />,
  '/projects': () => (onHost ? <HostedProjectsPage /> : <ProjectsPage />), '/work': () => <WorkPage />, '/agents': () => (onHost ? <ConversationsPage /> : <AgentsPage />), '/models': () => <ModelsPage />,
  '/git': () => <GitPage />, '/pulls': () => (onHost ? <GitHubGitPage /> : <PullsPage />), '/jobs': () => (onHost ? <HostedJobsPage /> : <JobsPage />), '/agent-runs': () => (onHost ? <HostedAgentRunsPage /> : <AgentRunsPage />), '/quality': () => (onHost ? <HostedQualityPage /> : <QualityPage />), '/settings': () => <SettingsPage />, '/setup': () => <SetupPage />, '/server': () => <ServerPage />, '/pipeline': () => (onHost && !new URLSearchParams(location.search).has('computer') ? <GitHubPipelinePage /> : <PipelinePage />),
};

export function App() {
  const { path } = useLocation();
  const [state, setState] = useState<'ready' | 'signed-out' | 'gone' | null>(null);
  const [host, setHost] = useState<HostInfo | undefined>(), [where, setWhere] = useState<WhereBadge | undefined>();
  const [view, setView] = useState<CompanySwitch | undefined>();
  const read = () => { session().then((s) => { setView(s.view); setHost(s.host); setWhere(s.where); setState('ready'); }, (e: ApiError) => setState(e.status === 401 || e.status === 403 ? 'signed-out' : 'gone')); };
  useEffect(read, []);
  // A server has no working copy, so its Git address leads to what GitHub holds.
  const moved = MOVED[path] ?? (onHost ? ({ '/git': '/pulls', '/agents': '/connections' } as Record<string, string>)[path] : undefined);
  useEffect(() => { if (moved) navigate(moved + location.search, true); }, [moved]);
  if (moved) return null;
  if (state === 'signed-out' && onHost) { location.href = '/'; return null; }
  if (state === 'signed-out') return <div className="grid h-full place-items-center"><EmptyState icon={LogIn} title="You're not signed in">Run onecrew ui start in a terminal and open the link it prints.</EmptyState></div>;
  if (state === 'gone') return <div className="grid h-full place-items-center p-4"><EmptyState icon={CircleAlert} title={GONE} action={<Button onClick={() => { setState(null); read(); }}>Try again</Button>}>{onHost ? 'Check your connection.' : 'Run onecrew ui start in a terminal and open the link it prints.'}</EmptyState></div>;
  if (!state) return null;
  if (view?.problem) {
    return <div className="grid h-full place-items-center p-4"><EmptyState icon={CircleAlert} title={`${new URL(view.address).host} is not open from here`}
      action={<div className="flex flex-wrap justify-center gap-2"><Button onClick={() => openCompany(false, '/server')}>Sign in again</Button><Button variant="outline" onClick={() => openCompany(false)}>Show this computer</Button></div>}>{view.problem}</EmptyState></div>;
  }
  if (host && !host.ready) return <PageBoundary><Suspense fallback={<LoadingState />}><FirstSetup host={host} reload={read} /></Suspense></PageBoundary>;
  const terminal = document.documentElement.dataset.terminal === '1';
  // A page that lives on each person's own computer says so instead of failing to load.
  if (host?.pages && ROUTES[path] && !host.pages.includes(path)) {
    return <Shell terminal={terminal} host={host} {...(where ? { where } : {})} {...(view ? { view } : {})}>{host.elsewhere?.includes(path) && via
      ? <EmptyState icon={Laptop} title={`${pageFor(path)?.title ?? 'This page'}: only on your computer`} action={<Button onClick={() => openCompany(false, path)}>Show my computer</Button>}>The company server does not hold this page.</EmptyState>
      : host.elsewhere?.includes(path)
      ? <EmptyState icon={Laptop} title={`${pageFor(path)?.title ?? 'This page'} opens on your own computer`} action={<Button onClick={() => navigate('/server')}>Connect your computer</Button>}>Code, files, coding agents and their sign-ins stay on each person's computer, not on this server. Run <code>onecrew ui start</code> there to open this page.</EmptyState>
      : <EmptyState icon={CircleAlert} title="This page is not open to you">Ask a company owner if you need it.</EmptyState>}</Shell>;
  }
  const route = ROUTES[path];
  return <Shell terminal={terminal} {...(host ? { host } : {})} {...(where ? { where } : {})} {...(view ? { view } : {})}>{route ? <PageBoundary key={path}><Suspense fallback={<LoadingState />}>{route()}</Suspense></PageBoundary> : <EmptyState icon={CircleAlert} title="This page doesn't exist">Pick a page from the menu.</EmptyState>}</Shell>;
}
