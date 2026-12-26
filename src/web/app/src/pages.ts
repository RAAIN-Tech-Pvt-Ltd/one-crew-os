// Every page of the app: the parts of the seven places that `core/places.ts` lists, which the terminal's menu shows too.
import { Activity, FileText, KeyRound, BookOpen, Bot, CalendarClock, ClipboardCheck, FolderGit2, GitBranch, GitPullRequest, Inbox, KanbanSquare, Megaphone, Plug, Receipt, Rocket, Route, ScrollText, Server, Settings, ShieldCheck, Sparkles, SquareCode, Users, Building2, Code2, type LucideIcon } from 'lucide-react';
import { MOVED, PLACES, type PlaceId } from '../../../core/places.ts';

export { MOVED, PLACES };
export interface PageDef { path: string; title: string; icon: LucideIcon; place: PlaceId; group: string; keywords: string }

export const PLACE_ICONS: Record<PlaceId, LucideIcon> = { inbox: Inbox, agents: SquareCode, work: KanbanSquare, projects: FolderGit2, code: Code2, company: Building2, settings: Settings };
const ICONS: Record<string, LucideIcon> = {
  '/inbox': Inbox, '/agents': SquareCode, '/work': KanbanSquare, '/jobs': CalendarClock, '/agent-runs': Activity, '/projects': FolderGit2, '/git': GitBranch, '/pulls': GitPullRequest, '/qa': ClipboardCheck, '/quality': ShieldCheck, '/pipeline': Rocket,
  '/people': Users, '/access': KeyRound, '/documents': FileText, '/decisions': ScrollText, '/roles': Bot, '/briefings': BookOpen, '/runs': Receipt, '/posts': Megaphone, '/settings': Settings, '/connections': Plug, '/models': Route, '/server': Server, '/setup': Sparkles,
};

export const PAGES: PageDef[] = PLACES.flatMap((p) => p.parts.filter((x) => x.path).map((x) => ({ path: x.path!, title: p.parts.length > 1 ? x.title : p.title, icon: ICONS[x.path!] ?? PLACE_ICONS[p.id], place: p.id, group: p.title, keywords: `${p.title} ${x.words ?? ''}` })));

export const pageFor = (path: string): PageDef | undefined => PAGES.find((p) => p.path === path);
