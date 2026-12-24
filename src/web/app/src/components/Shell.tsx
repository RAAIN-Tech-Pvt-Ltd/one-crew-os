// The frame around every page: the sidebar, the top bar, the command palette and the terminal drawer.
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { Command } from 'cmdk';
import { Toaster } from 'sonner';
import { LogOut, Menu, MessageCircle, Moon, PanelLeftClose, Search, SquareTerminal, Sun, SunMoon } from 'lucide-react';
import { GROUPS, PAGES, pageFor } from '../pages.ts';
import { navigate, useLocation } from '../router.ts';
import { useApi, type HostInfo } from '../api.ts';
import { cn } from '../lib/utils.ts';
import { Button } from './ui/button.tsx';
import { Dialog, DialogContent, DialogTitle } from './ui/dialog.tsx';
import { Tooltip, TooltipProvider } from './ui/misc.tsx';
import { ChatPanel } from './ChatPanel.tsx';
import { Link } from './Link.tsx';
import logo from '../../../../../apps/onecrew-website/assets/logo.svg?url';

// The terminal's code is loaded the first time the drawer opens, so pages load fast.
const TerminalDrawer = lazy(() => import('./TerminalDrawer.tsx').then((m) => ({ default: m.TerminalDrawer })));

type Theme = 'system' | 'light' | 'dark';
const THEME_KEY = 'onecrew.theme';
const DRAWER_KEY = 'onecrew.terminal';

function applyTheme(t: Theme): void {
  const dark = t === 'dark' || (t === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

function Palette({ open, setOpen, onTerminal, onChat, terminal, pages }: { open: boolean; setOpen: (o: boolean) => void; onTerminal: () => void; onChat: () => void; terminal: boolean; pages: typeof PAGES }) {
  const go = (fn: () => void) => { setOpen(false); fn(); };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent hideClose className="top-[14%] max-w-xl translate-y-0 gap-0 overflow-hidden p-0" aria-describedby={undefined}>
        <DialogTitle className="sr-only">Search pages and commands</DialogTitle>
        <Command loop className="[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-2 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground">
          <div className="flex items-center gap-2 border-b px-4"><Search className="size-4 text-muted-foreground" aria-hidden />
            <Command.Input autoFocus placeholder="Search pages and commands…" className="h-12 w-full bg-transparent outline-none placeholder:text-muted-foreground" /></div>
          <Command.List className="max-h-[min(60vh,420px)] overflow-y-auto p-2">
            <Command.Empty className="py-8 text-center text-muted-foreground">Nothing matches.</Command.Empty>
            {GROUPS.filter((g) => pages.some((p) => p.group === g)).map((g) => (
              <Command.Group key={g} heading={g}>
                {pages.filter((p) => p.group === g).map((p) => (
                  <Command.Item key={p.path} value={`${p.title} ${p.keywords ?? ''}`} onSelect={() => go(() => navigate(p.path))} className="flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground">
                    <p.icon className="size-4 text-muted-foreground" aria-hidden />{p.title}
                  </Command.Item>
                ))}
              </Command.Group>
            ))}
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

export function Shell({ children, terminal, host }: { children: ReactNode; terminal: boolean; /** On a company server: whose it is, who is signed in and the pages it has. */ host?: HostInfo }) {
  const pages = host?.pages ? PAGES.filter((p) => host.pages!.includes(p.path)) : PAGES;
  const [chat, setChat] = useState(false);
  const { path } = useLocation();
  const page = pageFor(path);
  const [theme, setTheme] = useState<Theme>(() => (localStorage.getItem(THEME_KEY) as Theme) || 'system');
  const [drawer, setDrawer] = useState(() => terminal && localStorage.getItem(DRAWER_KEY) === 'open');
  const [opened, setOpened] = useState(drawer);
  const [palette, setPalette] = useState(false);
  const [nav, setNav] = useState(false);
  const inbox = useApi<{ items: { status: string }[] }>(host ? null : 'inbox');
  const waiting = inbox.data?.items.filter((i) => i.status === 'open').length ?? 0;

  useEffect(() => { applyTheme(theme); localStorage.setItem(THEME_KEY, theme); }, [theme]);
  useEffect(() => { if (drawer) setOpened(true); localStorage.setItem(DRAWER_KEY, drawer ? 'open' : 'closed'); }, [drawer]);
  useEffect(() => { setNav(false); }, [path]);
  useEffect(() => { document.title = (page ? page.title + ' · ' : '') + 'OneCrew OS'; }, [page]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((o) => !o); }
      if (e.ctrlKey && e.key === '`' && terminal) { e.preventDefault(); setDrawer((d) => !d); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [terminal]);

  // Same order and icons as RAAIN Guard's web app: light, dark, then system (sun-moon).
  const next: Record<Theme, Theme> = { light: 'dark', dark: 'system', system: 'light' };
  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : SunMoon;
  const themeName = { system: 'System', light: 'Light', dark: 'Dark' }[theme];
  const nextName = { system: 'System', light: 'Light', dark: 'Dark' }[next[theme]];

  return (
    <TooltipProvider>
      <div className="flex h-full">
        <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-card focus:px-3 focus:py-2">Skip to the page</a>
        {nav ? <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={() => setNav(false)} aria-hidden /> : null}
        <aside aria-label="Pages" className={cn('fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r bg-sidebar transition-transform lg:static lg:translate-x-0', nav ? 'translate-x-0' : '-translate-x-full')}>
          <div className="flex h-14 items-center gap-2.5 border-b px-4">
            <Link to={host ? '/server' : '/inbox'} className="flex items-center gap-2.5 rounded-md font-semibold tracking-tight"><img src={logo} alt="" className="size-7 rounded-md" />OneCrew OS</Link>
            <Button variant="ghost" size="icon-sm" className="ml-auto lg:hidden" aria-label="Close the menu" onClick={() => setNav(false)}><PanelLeftClose /></Button>
          </div>
          <nav className="flex-1 overflow-y-auto px-3 py-3">
            {GROUPS.filter((g) => pages.some((p) => p.group === g)).map((g) => (
              <div key={g} className="mb-4">
                <h2 className="px-2 pb-1.5 text-xs font-medium text-muted-foreground">{g}</h2>
                <ul className="grid gap-0.5">
                  {pages.filter((p) => p.group === g).map((p) => {
                    const active = p.path === path;
                    return (
                      <li key={p.path}>
                        <Link to={p.path} aria-current={active ? 'page' : undefined} className={cn('flex h-8 items-center gap-2.5 rounded-md px-2 text-sm font-medium transition-colors', active ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground')}>
                          <p.icon className="size-4 shrink-0" aria-hidden />{p.title}
                          {p.path === '/inbox' && waiting ? <span className="ml-auto rounded-full bg-primary px-1.5 text-xs font-semibold leading-5 text-primary-foreground tabular-nums" aria-label={`${waiting} waiting`}>{waiting}</span> : null}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </nav>
          <div className="flex items-center gap-2 border-t px-4 py-3 text-xs text-muted-foreground">
            {host ? <><span className="min-w-0 flex-1 truncate">{host.company || 'Company server'} · {host.you}</span><form method="post" action="/signout"><Button type="submit" variant="ghost" size="icon-sm" aria-label="Sign out"><LogOut /></Button></form></> : 'This computer · local workspace'}
          </div>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-card/80 px-4 backdrop-blur">
            <Button variant="ghost" size="icon-sm" className="lg:hidden" aria-label="Open the menu" onClick={() => setNav(true)}><Menu /></Button>
            <nav aria-label="Where you are" className="flex min-w-0 items-center gap-1.5 text-sm">
              {page ? <><span className="text-muted-foreground">{page.group}</span><span className="text-muted-foreground">/</span><span className="truncate font-medium">{page.title}</span></> : <span className="font-medium">Not found</span>}
            </nav>
            <button onClick={() => setPalette(true)} className="ml-auto flex h-9 w-full max-w-xs items-center gap-2 rounded-md border bg-muted/50 px-3 text-sm text-muted-foreground transition-colors hover:bg-muted max-sm:w-9 max-sm:px-2.5" aria-label="Search pages and commands">
              <Search className="size-4 shrink-0" aria-hidden /><span className="max-sm:hidden">Search…</span><kbd className="ml-auto rounded border bg-card px-1.5 font-mono text-[11px] max-sm:hidden">Ctrl K</kbd>
            </button>
            <Tooltip label={`Theme: ${themeName}`}><Button variant="ghost" size="icon" aria-label={`Theme: ${themeName}. Switch to ${nextName}`} onClick={() => setTheme(next[theme])}><ThemeIcon /></Button></Tooltip>
            <Tooltip label="Ask about your company"><Button variant={chat ? 'secondary' : 'ghost'} size="icon" aria-label="Open the chat" onClick={() => setChat(true)}><MessageCircle /></Button></Tooltip>
            {terminal ? <Tooltip label={drawer ? 'Hide the terminal (Ctrl `)' : 'Show the terminal (Ctrl `)'}><Button variant={drawer ? 'secondary' : 'ghost'} size="icon" aria-pressed={drawer} aria-label={drawer ? 'Hide the terminal' : 'Show the terminal'} onClick={() => setDrawer((d) => !d)}><SquareTerminal /></Button></Tooltip> : null}
          </header>
          <main id="content" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto outline-none">
            <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-8 sm:py-8">{children}</div>
          </main>
          {terminal && opened ? <Suspense fallback={null}><TerminalDrawer open={drawer} onClose={() => setDrawer(false)} /></Suspense> : null}
        </div>
        <Palette open={palette} setOpen={setPalette} onTerminal={() => setDrawer(true)} onChat={() => setChat(true)} terminal={terminal} pages={pages} />
        <ChatPanel open={chat} setOpen={setChat} />
        <Toaster position="bottom-right" richColors closeButton theme={theme === 'system' ? 'system' : theme} />
      </div>
    </TooltipProvider>
  );
}
