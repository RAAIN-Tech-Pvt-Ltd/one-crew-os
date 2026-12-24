import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { CircleAlert, Laptop, LogIn } from 'lucide-react';
import { Shell } from './components/Shell.tsx';
import { EmptyState, LoadingState } from './components/app.tsx';
import { InboxPage } from './pages/Inbox.tsx';

// Pages other than the Inbox load when first opened, so the app starts fast.
const company = () => import('./pages/Company.tsx');
const work = () => import('./pages/Work.tsx');
const engineering = () => import('./pages/Engineering.tsx');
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
const ReleasesPage = lazy(() => engineering().then((m) => ({ default: m.ReleasesPage })));
const ModelsPage = lazy(() => import('./pages/Models.tsx').then((m) => ({ default: m.ModelsPage })));
const QaPage = lazy(() => import('./pages/Qa.tsx').then((m) => ({ default: m.QaPage })));
const PostsPage = lazy(() => import('./pages/Posts.tsx').then((m) => ({ default: m.PostsPage })));
const SetupPage = lazy(() => import('./pages/Setup.tsx').then((m) => ({ default: m.SetupPage })));
const SettingsPage = lazy(() => import('./pages/Settings.tsx').then((m) => ({ default: m.SettingsPage })));
const PipelinePage = lazy(() => import('./pages/Pipeline.tsx').then((m) => ({ default: m.PipelinePage })));
const ServerPage = lazy(() => import('./pages/Server.tsx').then((m) => ({ default: m.ServerPage })));
const FirstSetup = lazy(() => import('./pages/FirstSetup.tsx').then((m) => ({ default: m.FirstSetup })));
import { useLocation } from './router.ts';
import { onHost, session, type HostInfo } from './api.ts';

export const ROUTES: Record<string, () => ReactNode> = {
  '/inbox': () => <InboxPage />, '/people': () => <PeoplePage />, '/decisions': () => <DecisionsPage />, '/briefings': () => <BriefingsPage />,
  '/roles': () => <RolesPage />, '/runs': () => <RunsPage />, '/posts': () => <PostsPage />, '/qa': () => <QaPage />, '/connections': () => <ConnectionsPage />,
  '/projects': () => <ProjectsPage />, '/work': () => <WorkPage />, '/agents': () => <AgentsPage />, '/models': () => <ModelsPage />,
  '/git': () => <GitPage />, '/quality': () => <QualityPage />, '/releases': () => <ReleasesPage />, '/settings': () => <SettingsPage />, '/setup': () => <SetupPage />, '/server': () => <ServerPage />, '/pipeline': () => <PipelinePage />,
};

export function App() {
  const { path } = useLocation();
  const [state, setState] = useState<'ready' | 'signed-out' | null>(null);
  const [host, setHost] = useState<HostInfo | undefined>();
  const read = () => { session().then((s) => { setHost(s.host); setState('ready'); }, () => setState('signed-out')); };
  useEffect(read, []);
  if (state === 'signed-out' && onHost) { location.href = '/'; return null; }
  if (state === 'signed-out') return <div className="grid h-full place-items-center"><EmptyState icon={LogIn} title="You're not signed in">Run onecrew ui start in a terminal and open the link it prints.</EmptyState></div>;
  if (!state) return null;
  if (host && !host.ready) return <Suspense fallback={<LoadingState />}><FirstSetup host={host} reload={read} /></Suspense>;
  const terminal = document.documentElement.dataset.terminal === '1';
  // A page that lives on each person's own computer says so instead of failing to load.
  if (host?.pages && ROUTES[path] && !host.pages.includes(path)) return <Shell terminal={terminal} host={host}><EmptyState icon={Laptop} title="This page is on your own computer">Projects, coding agents, git and tests stay on your computer. Open OneCrew OS there, and connect it on the Company server page.</EmptyState></Shell>;
  const route = ROUTES[path];
  return <Shell terminal={terminal} {...(host ? { host } : {})}>{route ? <Suspense key={path} fallback={<LoadingState />}>{route()}</Suspense> : <EmptyState icon={CircleAlert} title="This page doesn't exist">Pick a page from the menu.</EmptyState>}</Shell>;
}
