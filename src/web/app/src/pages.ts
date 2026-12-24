// Every page of the app, grouped as the sidebar shows them.
import { Activity, BookOpen, Bot, ClipboardCheck, FolderGit2, GitBranch, Inbox, KanbanSquare, Megaphone, Plug, Rocket, Route, ScrollText, Server, Settings, Workflow, ShieldCheck, Sparkles, SquareCode, Users, type LucideIcon } from 'lucide-react';

export interface PageDef { path: string; title: string; icon: LucideIcon; group: string; keywords?: string }

export const GROUPS = ['Home', 'Company', 'Work', 'Engineering', 'System'] as const;

export const PAGES: PageDef[] = [
  { path: '/inbox', title: 'Inbox', icon: Inbox, group: 'Home', keywords: 'findings review approve' },
  { path: '/people', title: 'People', icon: Users, group: 'Company', keywords: 'employees team onboarding' },
  { path: '/decisions', title: 'Decisions', icon: ScrollText, group: 'Company', keywords: 'approve propose' },
  { path: '/briefings', title: 'Briefings', icon: BookOpen, group: 'Company', keywords: 'reports' },
  { path: '/roles', title: 'Role assistants', icon: Bot, group: 'Company', keywords: 'roles agents ceo cto' },
  { path: '/runs', title: 'Runs and spend', icon: Activity, group: 'Company', keywords: 'budget cost' },
  { path: '/posts', title: 'Posts', icon: Megaphone, group: 'Company', keywords: 'social media calendar approve publish linkedin x' },
  { path: '/projects', title: 'Projects', icon: FolderGit2, group: 'Work', keywords: 'start stop logs services' },
  { path: '/work', title: 'Work map', icon: KanbanSquare, group: 'Work', keywords: 'tasks claim board' },
  { path: '/agents', title: 'Coding agents', icon: SquareCode, group: 'Work', keywords: 'sessions approvals rules claude codex' },
  { path: '/models', title: 'Models', icon: Route, group: 'Work', keywords: 'routing presets providers claude codex gemini opencode' },
  { path: '/git', title: 'Git and GitHub', icon: GitBranch, group: 'Engineering', keywords: 'commit push pull request issues' },
  { path: '/qa', title: 'QA', icon: ClipboardCheck, group: 'Engineering', keywords: 'test cases browser evidence live run' },
  { path: '/quality', title: 'Quality', icon: ShieldCheck, group: 'Engineering', keywords: 'tests checks audit' },
  { path: '/pipeline', title: 'Test and release', icon: Workflow, group: 'Engineering', keywords: 'pipeline deploy staging production environments go no-go ci cd tests' },
  { path: '/releases', title: 'Releases', icon: Rocket, group: 'Engineering', keywords: 'version' },
  { path: '/connections', title: 'Connections', icon: Plug, group: 'System', keywords: 'github slack integrations social linkedin x facebook instagram youtube tiktok' },
  { path: '/server', title: 'Company server', icon: Server, group: 'System', keywords: 'host self-hosted connect chat agent team jobs' },
  { path: '/setup', title: 'Setup', icon: Sparkles, group: 'System', keywords: 'set up configure company folders agent rules first run' },
  { path: '/settings', title: 'Settings', icon: Settings, group: 'System', keywords: 'config preferences' },
];

export const pageFor = (path: string): PageDef | undefined => PAGES.find((p) => p.path === path);
