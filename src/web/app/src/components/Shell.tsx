// The frame around every page: the sidebar, the top bar, the command palette and the terminal drawer.
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { Command } from 'cmdk';
import { Toaster } from 'sonner';
import { Building2, Laptop, LogOut, Menu, MessageCircle, Moon, PanelLeftClose, Search, SquareTerminal, Sun, SunMoon } from 'lucide-react';
import { PAGES, pageFor, PLACE_ICONS, PLACES } from '../pages.ts';
import type { WhereBadge } from '../../../../core/places.ts';
import { navigate, useLocation } from '../router.ts';
import { act, GONE, onHost, useApi, useReach, via, type CompanySwitch, type HostInfo } from '../api.ts';
import { Notice, openCompany, perform } from './app.tsx';
import { ClockButton } from './Day.tsx';
import { NativeSelect } from './ui/input.tsx';
import { cn } from '../lib/utils.ts';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog.tsx';
import { Badge, type Tone } from './ui/badge.tsx';
import { Tooltip, TooltipProvider } from './ui/misc.tsx';
import { PanelContext, type Panel } from './SidePanel.tsx';
import { Link } from './Link.tsx';
import logo from '../../../../../apps/onecrew-website/assets/logo.svg?url';

// The terminal's code is loaded the first time the drawer opens, so pages load fast.
const ChatPanel = lazy(() => import('./ChatPanel.tsx').then((m) => ({ default: m.ChatPanel })));
const SessionPanel = lazy(() => import('./SessionPanel.tsx').then((m) => ({ default: m.SessionPanel })));
const TerminalDrawer = lazy(() => import('./TerminalDrawer.tsx').then((m) => ({ default: m.TerminalDrawer })));

type Theme = 'system' | 'light' | 'dark';
const THEME_KEY = 'onecrew.theme';
const DRAWER_KEY = 'onecrew.terminal';

function applyTheme(t: Theme): void {
  const dark = t === 'dark' || (t === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

const ITEM = 'flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground';
/** Each kind of environment has its own colour, the same as in the terminal's header. */
const WHERE: Record<WhereBadge['kind'], Tone> = { local: 'info', connected: 'success', server: 'default' };

/** The part of each place that was open last, so the menu goes back to it. */
const lastOpen = new Map<string, string>();

interface Found { sessions: { id: string; title: string }[]; projects: { name: string }[]; tasks: { id: string; title: string }[]; people: { id: string; name?: string; login?: string }[] }
/** What the search finds beside pages, read when it opens and only from pages the person has. */
function useFound(open: boolean, has: (path: string) => boolean): Found {
  const read = <T,>(name: string, path: string) => useApi<T>(open && has(path) ? name : null).data;
  return {
    sessions: read<{ sessions: Found['sessions'] }>('sessions', '/agents')?.sessions?.slice(0, 100) ?? [], projects: read<{ projects: Found['projects'] }>('status', '/projects')?.projects ?? [],
    tasks: read<{ items: Found['tasks'] }>('work', '/work')?.items?.slice(0, 200) ?? [], people: read<{ people: Found['people'] }>('people', '/people')?.people ?? [],
  };
}

function Palette({ open, setOpen, onTerminal, onChat, onSession, terminal, pages, has }: { open: boolean; setOpen: (o: boolean) => void; onTerminal: () => void; onChat: () => void; onSession: (id: string) => void; terminal: boolean; pages: typeof PAGES; has: (path: string) => boolean }) {
  const found = useFound(open, has), [typed, setTyped] = useState('');
  useEffect(() => { if (open) setTyped(''); }, [open]);
  const kinds = [
    { heading: 'Sessions', items: found.sessions.map((s) => ({ key: s.id, label: s.title, run: () => { navigate('/agents'); onSession(s.id); } })) },
    { heading: 'Projects', items: found.projects.map((p) => ({ key: p.name, label: p.name, run: () => navigate('/projects') })) },
    { heading: 'Tasks', items: found.tasks.map((w) => ({ key: w.id, label: `${w.id} ${w.title}`, run: () => navigate('/work') })) },
    { heading: 'People', items: found.people.map((p) => ({ key: p.id, label: p.name || p.login || p.id, run: () => navigate('/people') })) },
  ];
  const go = (fn: () => void) => { setOpen(false); fn(); };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent hideClose className="top-[14%] max-w-xl translate-y-0 gap-0 overflow-hidden p-0" aria-describedby={undefined}>
        <DialogTitle className="sr-only">Search everything</DialogTitle>
        <Command loop className="[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-2 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground">
          <div className="flex items-center gap-2 border-b px-4"><Search className="size-4 text-muted-foreground" aria-hidden />
            <Command.Input autoFocus value={typed} onValueChange={setTyped} placeholder="Search pages, sessions, projects, tasks and people…" className="h-12 w-full bg-transparent outline-none placeholder:text-muted-foreground" /></div>
          <Command.List className="max-h-[min(60vh,420px)] overflow-y-auto p-2">
            <Command.Empty className="py-8 text-center text-muted-foreground">Nothing matches.</Command.Empty>
            {PLACES.filter((g) => pages.some((p) => p.place === g.id)).map((g) => (
              <Command.Group key={g.id} heading={g.title}>
                {pages.filter((p) => p.place === g.id).map((p) => (
                  <Command.Item key={p.path} value={`${p.title} ${p.keywords}`} onSelect={() => go(() => navigate(p.path))} className="flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground">
                    <p.icon className="size-4 text-muted-foreground" aria-hidden />{p.title}
                  </Command.Item>
                ))}
              </Command.Group>
            ))}
            {/* With nothing typed only the places are listed: they are what is wanted then. */}
            {typed ? kinds.filter((k) => k.items.length).map((k) => <Command.Group key={k.heading} heading={k.heading}>{k.items.map((i) => <Command.Item key={i.key} value={`${k.heading} ${i.label} ${i.key}`} onSelect={() => go(i.run)} className={ITEM}><span className="truncate">{i.label}</span></Command.Item>)}</Command.Group>) : null}
            <Command.Group heading="Actions">
              <Command.Item value="ask chat question company assistant" onSelect={() => go(onChat)} className="flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 data-[selected=true]:bg-accent">
                <MessageCircle className="size-4 text-muted-foreground" aria-hidden />Ask about your company
              </Command.Item>
              {terminal ? <Command.Item value="open terminal shell command line" onSelect={() => go(onTerminal)} className="flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 data-[selected=true]:bg-accent">
                <SquareTerminal className="size-4 text-muted-foreground" aria-hidden />Open the terminal<kbd className="ml-auto text-xs text-muted-foreground">Ctrl `</kbd>
              </Command.Item> : null}
            </Command.Group>
          </Command.List>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

/** On a computer signed in to the company server: whose pages are shown, this computer's or the company's. */
function Whose({ view }: { view: CompanySwitch }) {
  const waiting = useApi<{ waiting: number }>(view.on ? null : 'company-waiting').data?.waiting ?? 0, name = new URL(view.address).host;
  const choice = (on: boolean, label: string, Icon: typeof Laptop, about: string) => (
    <button type="button" aria-pressed={view.on === on} title={about} onClick={() => { if (view.on !== on) openCompany(on); }}
      className={cn('flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors', view.on === on ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
      <Icon className="size-3.5 shrink-0" aria-hidden /><span className="truncate">{label}</span>
      {on && waiting ? <span className="rounded-full bg-primary px-1.5 text-[11px] font-semibold leading-4 text-primary-foreground tabular-nums" aria-label={`${waiting} waiting there`}>{waiting}</span> : null}
    </button>
  );
  return <div role="group" aria-label="Whose pages to show" className="mx-3 mt-3 flex gap-1 rounded-lg bg-muted p-1">{choice(false, 'My computer', Laptop, 'Your projects, agents and files')}{choice(true, 'Company', Building2, `What ${name} holds, as you`)}</div>;
}

/** Which part of the company the Inbox, reports and runs are about, for a company that has more than one. */
function ScopePick() {
  const d = useApi<{ scope: string; choices: string[] }>('scope').data;
  if (!d?.choices || d.choices.length < 2) return null;
  const name = (c: string): string => { const [kind = '', id] = c.split(':'); return id ? `${id} (${kind})` : 'The whole company'; };
  return <label className="mx-3 mt-3 grid gap-1 text-xs text-muted-foreground">Showing
    <NativeSelect value={d.scope} onChange={(e) => void perform(() => act('scope', { scope: e.target.value }), () => location.reload())}>{d.choices.map((c) => <option key={c} value={c}>{name(c)}</option>)}</NativeSelect></label>;
}

/** Says that what is shown is from before, when the server behind the page stopped or no longer knows this sign-in. */
function Unreachable() {
  const reach = useReach();
  if (reach === 'ok') return null;
  const start = <>Run <code className="font-mono">onecrew ui start</code> in a terminal and open the link it prints.</>;
  return (
    <div role="alert" className="mb-6"><Notice tone="warning"><span className="flex flex-wrap items-center justify-between gap-2">
      <span><b>{reach === 'gone' ? GONE : 'You are signed out.'}</b> What you see here may be out of date. {onHost ? (reach === 'gone' ? 'This page looks again by itself.' : '') : start}</span>
      {onHost && reach === 'signed-out' ? <Button size="sm" variant="outline" onClick={() => { location.href = `/?back=${encodeURIComponent(location.pathname + location.search)}`; }}>Sign in again</Button> : null}
    </span></Notice></div>
  );
}

export function Shell({ children, terminal, host, where, view }: { view?: CompanySwitch; children: ReactNode; terminal: boolean; /** Where the product runs, as the badge says it. */ where?: WhereBadge; /** On a company server: whose it is, who is signed in and the pages it has. */ host?: HostInfo }) {
  const pages = host?.pages ? PAGES.filter((p) => host.pages!.includes(p.path) || host.elsewhere?.includes(p.path)) : PAGES;
  // One panel beside the page at a time: the company chat, or one agent session.
  const [panel, setPanel] = useState<Panel>(null);
  const chat = panel?.kind === 'chat';
  const close = () => { setPanel(null); setFull(false); };
  const [full, setFull] = useState(false);
  const { path } = useLocation();
  const page = pageFor(path);
  const parts = page ? pages.filter((p) => p.place === page.place) : [];
  const away = (p: string) => host?.elsewhere?.includes(p) === true;
  if (page) lastOpen.set(page.place, path);
  /** Where a place opens: the part that was open last, else the first one that works here. */
  const opens = (id: string) => { const own = pages.filter((p) => p.place === id); return own.find((p) => p.path === lastOpen.get(id))?.path ?? (own.find((p) => !away(p.path)) ?? own[0])!.path; };
  const places = PLACES.filter((g) => pages.some((p) => p.place === g.id));
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem(THEME_KEY) as Theme) || 'system');
  const [drawer, setDrawer] = useState(() => terminal && localStorage.getItem(DRAWER_KEY) === 'open');
  const [opened, setOpened] = useState(drawer);
  const [palette, setPalette] = useState(false);
  const [nav, setNav] = useState(false);
  const inbox = useApi<{ items: { status: string }[] }>(host && !host.pages?.includes('/inbox') ? null : 'inbox');
  const newer = useApi<{ update?: string }>('session');
  const waiting = inbox.data?.items.filter((i) => i.status === 'open').length ?? 0;

  useEffect(() => { applyTheme(theme); localStorage.setItem(THEME_KEY, theme); }, [theme]);
  useEffect(() => { if (drawer) setOpened(true); localStorage.setItem(DRAWER_KEY, drawer ? 'open' : 'closed'); }, [drawer]);
  useEffect(() => { setNav(false); }, [path]);
  // On a phone the parts of a place are wider than the window: the one that is open is brought into view.
  const tabs = useRef<HTMLUListElement>(null);
  useEffect(() => { tabs.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest', inline: 'center' }); }, [path, parts.length]);
  useEffect(() => { document.title = (page ? page.title + ' · ' : '') + 'OneCrew OS'; }, [page]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((o) => !o); }
      // Alt+1 to Alt+7 open the places, as in the terminal.
      if (e.altKey && !e.ctrlKey && !e.metaKey && /^Digit[1-7]$/.test(e.code)) { const at = PLACES[Number(e.code.slice(5)) - 1]!; if (places.includes(at)) { e.preventDefault(); navigate(opens(at.id)); } }
      if (e.ctrlKey && e.key === '`' && terminal) { e.preventDefault(); setDrawer((d) => !d); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  // Same order and icons as RAAIN Guard's web app: light, dark, then system (sun-moon).
  const next: Record<Theme, Theme> = { light: 'dark', dark: 'system', system: 'light' };
  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : SunMoon;
  const themeName = { system: 'System', light: 'Light', dark: 'Dark' }[theme];
  const nextName = { system: 'System', light: 'Light', dark: 'Dark' }[next[theme]];

  return (
    <TooltipProvider>
      <div className="relative flex h-full overflow-hidden">
        <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-card focus:px-3 focus:py-2">Skip to the page</a>
        {nav ? <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={() => setNav(false)} aria-hidden /> : null}
        <aside aria-label="Pages" className={cn('fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r bg-sidebar transition-transform lg:static lg:translate-x-0', nav ? 'translate-x-0' : '-translate-x-full')}>
          <div className="flex h-14 items-center gap-2.5 border-b px-4">
            <Link to="/inbox" className="flex items-center gap-2.5 rounded-md font-semibold tracking-tight"><img src={logo} alt="" className="size-7 rounded-md" />OneCrew OS</Link>
            <Button variant="ghost" size="icon-sm" className="ml-auto lg:hidden" aria-label="Close the menu" onClick={() => setNav(false)}><PanelLeftClose /></Button>
          </div>
          {view ? <Whose view={view} /> : null}
          {host ? null : <ScopePick />}
          <nav className="flex-1 overflow-y-auto px-3 py-3">
            <ul className="grid gap-1">
              {places.map((g) => {
                const active = page?.place === g.id, Icon = PLACE_ICONS[g.id];
                return (
                  <li key={g.id}>
                    <Link to={opens(g.id)} aria-current={active ? 'page' : undefined} title={`${g.about} (Alt+${PLACES.indexOf(g) + 1})`} className={cn('flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm font-medium transition-colors', active ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground')}>
                      <Icon className="size-4 shrink-0" aria-hidden />{g.title}
                      {pages.filter((p) => p.place === g.id).every((p) => away(p.path)) ? <Laptop className="ml-auto size-3.5 shrink-0 opacity-60" role="img" aria-label="On your own computer" /> : null}
                      {g.id === 'inbox' && waiting ? <span className="ml-auto rounded-full bg-primary px-1.5 text-xs font-semibold leading-5 text-primary-foreground tabular-nums" aria-label={`${waiting} waiting`}>{waiting}</span> : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className="flex items-center gap-2 border-t px-4 py-3 text-xs text-muted-foreground">
            {host ? <><span className="min-w-0 flex-1 truncate">{host.company || 'Company server'} · {host.you}</span>{via ? null : <form method="post" action="/signout"><Button type="submit" variant="ghost" size="icon-sm" aria-label="Sign out"><LogOut /></Button></form>}</> : 'Your own computer'}
          </div>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-card/80 px-4 backdrop-blur">
            <Button variant="ghost" size="icon-sm" className="lg:hidden" aria-label="Open the menu" onClick={() => setNav(true)}><Menu /></Button>
            <nav aria-label="Where you are" className="flex min-w-0 items-center gap-1.5 text-sm">
              {page ? <>{parts.length > 1 ? <><span className="text-muted-foreground max-sm:hidden">{page.group}</span><span className="text-muted-foreground max-sm:hidden">/</span></> : null}<span className="truncate font-medium">{page.title}</span></> : <span className="font-medium">Not found</span>}
            </nav>
            {where ? <Tooltip label={where.about}><Badge variant={WHERE[where.kind]} tabIndex={0} className="min-w-0 shrink" aria-label={`${where.label}. ${where.about}`}><span className="truncate max-md:hidden">{where.label}</span><span className="md:hidden">{where.short}</span></Badge></Tooltip> : null}
            {newer.data?.update ? <Link to="/settings?tab=version" className="shrink-0"><Badge variant="warning">Update {newer.data.update}</Badge></Link> : null}
            <button onClick={() => setPalette(true)} className="ml-auto flex h-9 w-full max-w-xs items-center gap-2 rounded-md border bg-muted/50 px-3 text-sm text-muted-foreground transition-colors hover:bg-muted max-sm:w-9 max-sm:px-2.5" title="Search everything">
              <Search className="size-4 shrink-0" aria-hidden /><span className="max-sm:sr-only">Search…</span><kbd aria-hidden className="ml-auto rounded border bg-card px-1.5 font-mono text-[11px] max-sm:hidden">Ctrl K</kbd>
            </button>
            <ClockButton />
            <Tooltip label={`Theme: ${themeName}`}><Button variant="ghost" size="icon" aria-label={`Theme: ${themeName}. Switch to ${nextName}`} onClick={() => setTheme(next[theme])}><ThemeIcon /></Button></Tooltip>
            <Tooltip label="Ask about your company"><Button variant={chat ? 'secondary' : 'ghost'} size="icon" aria-label={chat ? 'Close the company chat' : 'Open the chat'} aria-pressed={chat} onClick={() => (chat ? close() : setPanel({ kind: 'chat' }))}><MessageCircle /></Button></Tooltip>
            {terminal ? <Tooltip label={drawer ? 'Hide the terminal (Ctrl `)' : 'Show the terminal (Ctrl `)'}><Button variant={drawer ? 'secondary' : 'ghost'} size="icon" aria-pressed={drawer} aria-label={drawer ? 'Hide the terminal' : 'Show the terminal'} onClick={() => setDrawer((d) => !d)}><SquareTerminal /></Button></Tooltip> : null}
          </header>
          {parts.length > 1 ? <nav aria-label={`Parts of ${page!.group}`} className="shrink-0 overflow-x-auto overflow-y-hidden border-b bg-card/80 px-4"><ul ref={tabs} className="flex w-max gap-1">
            {parts.map((p) => <li key={p.path}><Link to={p.path} aria-current={p.path === path ? 'page' : undefined} className={cn('flex h-10 items-center gap-2 whitespace-nowrap border-b-2 px-3 text-sm font-medium transition-colors', p.path === path ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}>{p.title}{away(p.path) ? <Laptop className="size-3.5 shrink-0 opacity-60" role="img" aria-label="On your own computer" /> : null}</Link></li>)}
          </ul></nav> : null}
          <div className="relative flex min-h-0 flex-1">
            {/* Positioned, so a label hidden from sight far down a page is placed in it and does not make the window scroll too. */}
            <main id="content" tabIndex={-1} className={cn('relative min-h-0 min-w-0 flex-1 overflow-y-auto outline-none', panel && full && 'hidden')}>
              {/* Pages lay out by the space they have, which an open panel takes from. */}<div className="@container mx-auto w-full max-w-7xl px-4 py-6 sm:px-8 sm:py-8"><PanelContext.Provider value={{ panel, open: setPanel }}><Unreachable />{view && !view.on && page?.place === 'company' ? <div className="mb-6"><Notice tone="info"><span className="flex flex-wrap items-center justify-between gap-2">These are the records kept on this computer. Your company's are on {new URL(view.address).host}.<Button size="sm" variant="outline" onClick={() => openCompany(true)}>Show the company's</Button></span></Notice></div> : null}{children}</PanelContext.Provider></div>
            </main>
            {chat ? <Suspense fallback={null}><ChatPanel key={panel?.kind === 'chat' ? `${panel.as ?? ''}:${panel.ask ?? ''}` : ''} {...(panel?.kind === 'chat' ? { start: { ask: panel.ask ?? '', as: panel.as ?? '' } } : {})} full={full} setFull={setFull} onClose={close} /></Suspense> : null}
            {panel?.kind === 'session' ? <Suspense fallback={null}><SessionPanel key={panel.id} id={panel.id} full={full} setFull={setFull} onClose={close} /></Suspense> : null}
          </div>
          {terminal && opened ? <Suspense fallback={null}><TerminalDrawer open={drawer} onClose={() => setDrawer(false)} /></Suspense> : null}
        </div>
        <Palette open={palette} setOpen={setPalette} onTerminal={() => setDrawer(true)} onChat={() => setPanel({ kind: 'chat' })} onSession={(id) => setPanel({ kind: 'session', id })} terminal={terminal} pages={pages} has={(p) => pages.some((x) => x.path === p) && !away(p)} />
        <Toaster position="bottom-right" richColors closeButton theme={theme === 'system' ? 'system' : theme} />
      </div>
    </TooltipProvider>
  );
}
