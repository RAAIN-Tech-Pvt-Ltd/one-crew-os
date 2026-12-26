/**
 * The real terminal screen in the browser. The product itself runs in a pseudo-terminal and the page only draws it, so
 * the web has every command and screen the terminal has. This is full shell access for whoever is signed in: the
 * server in front of it checks the session, the origin and the CSRF token before anything reaches it.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { ServerResponse } from 'node:http';
import { loadShellDeps, release, type ShellDeps } from '../core/shell/pty.ts';
import { PALETTES } from '../ui/theme.ts';
import { LOGO_SVGS } from '../ui/brand-data.ts';
import { PAGE_OSC } from '../ui/sixel.ts';
import { APP_LANDING } from './pages.ts';

/** Output kept so a reloaded page shows the screen again. */
const KEPT = 200_000;
/** With no page open this long, the program is ended; opening the page starts it again. */
export const IDLE_MS = 10 * 60_000;
const CLEAR = '\u001b[2J';
/** Ctrl+L: the program draws its whole screen again. */
const REDRAW = '\f';

/**
 * The terminal modes a program set (alternate screen, wrapping, mouse, colours), by mode. A reloaded page starts from
 * a reset terminal, so it is given these before the screen, or the screen is drawn wrapped and in the wrong colours.
 */
function noteModes(modes: Map<string, string>, text: string): void {
  for (const m of text.matchAll(/\u001b\[\?([\d;]+)([hl])/g)) for (const n of m[1]!.split(';')) modes.set(`?${n}`, `\u001b[?${n}${m[2]}`);
  for (const m of text.matchAll(/\u001b\](4;\d+|10|11);[^\u0007\u001b]*(?:\u0007|\u001b\\)/g)) modes.set(`]${m[1]}`, m[0]);
  if (/\u001b\]10[45](?:\u0007|\u001b\\)|\u001b\]11[01](?:\u0007|\u001b\\)/.test(text)) for (const k of [...modes.keys()]) if (k.startsWith(']')) modes.delete(k);
}

export interface TerminalOptions {
  cwd: string;
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  load?: () => Promise<ShellDeps | string>;
  /** How long the program runs with no page open; IDLE_MS when not given. */
  idleMs?: number;
}

interface Running {
  pty: ReturnType<ShellDeps['spawn']>;
  /** What was drawn since the program last cleared the screen: replayed, it rebuilds the screen exactly. */
  past: string;
  /** Whether `past` lost its start to the size limit, so the program is asked to redraw instead. */
  cut: boolean;
  modes: Map<string, string>;
  /** The end of the last output, so a sequence split between two outputs is still read. */
  carry: string;
  watchers: Set<ServerResponse>;
  idle?: NodeJS.Timeout;
}

const event = (res: ServerResponse, name: string, data: string): void => { res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`); };

/**
 * What the browser's terminal can show: no Sixel images, so the logo is drawn in text cells, and exact colours. The
 * daemon's own environment may describe the terminal it was started from, which is a different screen.
 */
export function browserEnv(from: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...from, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'onecrew-web', ONECREW_MOUSE: '1', ONECREW_GRAPHICS: 'p:9x18' };
  delete env.ONECREW_LOGO;
  delete env.NO_COLOR;
  delete env.WT_SESSION;
  return env;
}

/** The program of the panel under a page is another one than the whole window's: it leaves out the menu that the page already has. */
export const panelOf = (session: string, forWhat: string | null): { id: string; panel: boolean } => (forWhat === 'panel' ? { id: `${session}:panel`, panel: true } : { id: session, panel: false });

export class WebTerminal {
  private readonly running = new Map<string, Promise<Running | string>>();
  private readonly opts: TerminalOptions;

  constructor(opts: TerminalOptions) {
    this.opts = opts;
  }

  private async open(id: string, panel: boolean): Promise<Running | string> {
    const deps = await (this.opts.load ?? loadShellDeps)();
    if (typeof deps === 'string') return `The terminal cannot run here: ${deps}. Run npm install in the product folder.`;
    const env = { ...browserEnv(this.opts.env ?? process.env), ...(panel ? { ONECREW_EMBEDDED: '1' } : {}) };
    const pty = deps.spawn(this.opts.command, this.opts.args, { name: 'xterm-256color', cols: 120, rows: 32, cwd: this.opts.cwd, env });
    const state: Running = { pty, past: '', cut: false, modes: new Map(), carry: '', watchers: new Set() };
    pty.onData((d) => {
      const seen = state.carry + d;
      noteModes(state.modes, seen);
      state.carry = seen.slice(-96);
      const clear = seen.lastIndexOf(CLEAR);
      if (clear >= 0) { state.past = seen.slice(clear); state.cut = false; }
      else if (state.past.length + d.length > KEPT) { state.past = (state.past + d).slice(-KEPT); state.cut = true; }
      else state.past += d;
      for (const res of state.watchers) event(res, 'output', d);
    });
    pty.onExit(() => {
      clearTimeout(state.idle);
      release(pty, true);
      this.running.delete(id);
      for (const res of state.watchers) { event(res, 'ended', 'The terminal ended. Reload the page to open it again.'); res.end(); }
    });
    return state;
  }

  /** Sends this session's screen to the page as it changes, starting the product when it is not running yet. */
  async watch(id: string, res: ServerResponse, panel = false): Promise<void> {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
    // The page waits for the headers, and there may be no output for a while.
    res.flushHeaders();
    let starting = this.running.get(id);
    if (!starting) { starting = this.open(id, panel); this.running.set(id, starting); }
    const state = await starting.catch((err: Error) => err.message);
    if (typeof state === 'string') { this.running.delete(id); event(res, 'ended', state); res.end(); return; }
    clearTimeout(state.idle);
    // The page's terminal was reset: the modes first, then the screen since its last clear, or a fresh drawing.
    const modes = [...state.modes.values()].join('');
    if (state.cut) { if (modes) event(res, 'output', modes + CLEAR); state.pty.write(REDRAW); }
    else if (modes || state.past) event(res, 'output', modes + state.past);
    state.watchers.add(res);
    res.on('close', () => {
      state.watchers.delete(res);
      // A page that closes because the program ended leaves nothing to end later.
      if (!state.watchers.size && this.running.get(id) === starting) state.idle = setTimeout(() => { if (!state.watchers.size) this.end(id); }, this.opts.idleMs ?? IDLE_MS);
    });
  }

  /** Ends one program, as when no page has watched it for a while. */
  private async end(id: string): Promise<void> {
    const starting = this.running.get(id);
    this.running.delete(id);
    const state = await starting?.catch(() => null);
    if (state && typeof state !== 'string') { clearTimeout(state.idle); release(state.pty, false); }
  }

  async write(id: string, data: string): Promise<boolean> {
    const state = await this.running.get(id);
    if (!state || typeof state === 'string') return false;
    state.pty.write(data);
    return true;
  }

  async resize(id: string, cols: number, rows: number): Promise<boolean> {
    const state = await this.running.get(id);
    const fits = (n: number) => Number.isInteger(n) && n >= 2 && n <= 1000;
    if (!state || typeof state === 'string' || !fits(cols) || !fits(rows)) return false;
    state.pty.resize(cols, rows);
    return true;
  }

  async stop(): Promise<void> {
    const all = [...this.running.values()];
    this.running.clear();
    for (const starting of all) {
      const state = await starting.catch(() => null);
      if (state && typeof state !== 'string') { clearTimeout(state.idle); release(state.pty, false); }
    }
  }
}

/** The files the page loads, by path; null when the packages are not installed. */
export function terminalAsset(path: string): { type: string; body: string } | null {
  if (path === '/terminal.js') return { type: 'text/javascript', body: SCRIPT };
  const mark = /^\/mark-(\d)\.svg$/.exec(path);
  if (mark && LOGO_SVGS[Number(mark[1])]) return { type: 'image/svg+xml', body: LOGO_SVGS[Number(mark[1])]! };
  if (path !== '/xterm.js' && path !== '/xterm.css') return null;
  try {
    const script = createRequire(import.meta.url).resolve('@xterm/xterm');
    return path === '/xterm.js'
      ? { type: 'text/javascript', body: readFileSync(script, 'utf8') }
      : { type: 'text/css', body: readFileSync(join(dirname(script), '..', 'css', 'xterm.css'), 'utf8') };
  } catch {
    return null;
  }
}

export const terminalPage = (): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>OneCrew OS</title>
<link rel="stylesheet" href="/xterm.css">
<style>html, body { margin: 0; height: 100%; overflow: hidden; background: #0c0c0c; } body { display: flex; flex-direction: column; } #screen { flex: 1; min-height: 0; padding: 4px 6px; } #note { color: #eee; background: #3a2a00; font: 14px system-ui; padding: 8px 12px; } #note button { margin-left: 12px; } #mark { position: absolute; z-index: 5; pointer-events: none; } #switch { display: flex; justify-content: flex-end; padding: 2px 8px; font: 13px system-ui; } #switch a { color: #ddd; padding: 4px 10px; border: 1px solid #555; border-radius: 6px; text-decoration: none; } #switch a:focus-visible { outline: 3px solid #8ab4f8; outline-offset: 2px; }</style>
</head><body><nav id="switch" aria-label="Switch"><a href="${APP_LANDING}" aria-label="Switch to the app">App</a></nav><div id="note" role="status">Opening onecrew…</div><div id="screen"></div>
<script src="/xterm.js"></script><script src="/terminal.js"></script></body></html>`;

// The size comes from one measured character, which saves a second package for fitting.
/** The palette as the browser terminal names its colours. */
const xtermTheme = (p: (typeof PALETTES)['dark']) => ({
  background: p.background, foreground: p.foreground, cursor: p.foreground,
  ...Object.fromEntries(['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'].map((n, i) => [n, p.colors[i]])),
});

const SCRIPT = `
const THEMES = ${JSON.stringify({ dark: xtermTheme(PALETTES.dark), light: xtermTheme(PALETTES.light) })};
const system = window.matchMedia('(prefers-color-scheme: light)');
const own = () => THEMES[system.matches ? 'light' : 'dark'];
const note = (text, again) => {
  const n = document.getElementById('note');
  n.textContent = text;
  n.hidden = !text;
  if (again) { const b = document.createElement('button'); b.textContent = 'Open again'; b.onclick = () => location.reload(); n.appendChild(b); }
};
if (!window.Terminal) note('The terminal files are not installed. Run npm install in the product folder, then ui open.');
else fetch('/api/session').then((r) => r.json()).then(({ csrf }) => {
  const term = new window.Terminal({ fontFamily: 'Cascadia Mono, Consolas, Menlo, monospace', fontSize: 14, cursorBlink: true, theme: own() });
  term.open(document.getElementById('screen'));
  term.focus();
  // The product leaves the logo's cells blank and says where they are; the real logo is laid over them.
  const mark = document.createElement('img');
  mark.id = 'mark';
  mark.alt = 'OneCrew OS';
  mark.hidden = true;
  const frames = [0, 1, 2, 3].map((n) => { const i = new Image(); i.src = '/mark-' + n + '.svg'; return i; });
  const place = () => {
    const drawn = document.querySelector('#screen .xterm-screen');
    if (!drawn || !mark.dataset.col) return;
    if (mark.parentNode !== drawn) drawn.appendChild(mark);
    const w = drawn.clientWidth / term.cols, h = drawn.clientHeight / term.rows;
    const side = Math.min(h * 3, w * 6);
    mark.style.width = mark.style.height = side + 'px';
    mark.style.left = (mark.dataset.col * w) + 'px';
    mark.style.top = (mark.dataset.row * h + (h * 3 - side) / 2) + 'px';
  };
  const hide = () => { mark.hidden = true; };
  term.parser.registerOscHandler(${PAGE_OSC}, (data) => {
    const [row, col, lit] = data.split(';').map(Number);
    mark.dataset.col = col - 1;
    mark.dataset.row = row - 1;
    mark.src = frames[Number(lit) + 1] ? frames[Number(lit) + 1].src : frames[0].src;
    mark.hidden = false;
    place();
    return true;
  });
  // A cleared or switched screen takes the logo with it, until the product says where it is again.
  term.parser.registerCsiHandler({ final: 'J' }, (p) => { if (p[0] === 2) hide(); return false; });
  for (const final of ['h', 'l']) term.parser.registerCsiHandler({ prefix: '?', final }, (p) => { if (p[0] === 1049) hide(); return false; });
  term.onResize(place);
  // With system chosen the browser follows the operating system; a theme chosen in the deck arrives as colour requests.
  const page = (colour) => { document.body.style.background = colour; };
  page(own().background);
  term.parser.registerOscHandler(11, (colour) => { page(colour); return false; });
  term.parser.registerOscHandler(111, () => { page(own().background); return false; });
  system.addEventListener('change', () => { term.options.theme = own(); page(own().background); });
  // One request at a time, so keys arrive in the order they were typed.
  let queue = Promise.resolve();
  const send = (what, body) => { queue = queue.then(() => fetch('/api/terminal/' + what, { method: 'POST', headers: { 'content-type': 'application/json', 'x-onecrew-csrf': csrf }, body: JSON.stringify(body) })).catch(() => note('The connection to onecrew was lost.', true)); };
  const box = document.getElementById('screen');
  const fit = () => {
    const drawn = box.querySelector('.xterm-screen');
    if (!drawn || !drawn.clientWidth) return;
    const cols = Math.max(40, Math.floor((box.clientWidth - 24) / (drawn.clientWidth / term.cols)));
    const rows = Math.max(12, Math.floor((box.clientHeight - 8) / (drawn.clientHeight / term.rows)));
    if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows);
    send('resize', { cols: term.cols, rows: term.rows });
  };
  const stream = new EventSource('/api/terminal/stream');
  let sized = false;
  stream.addEventListener('output', (e) => { term.write(JSON.parse(e.data)); if (!sized) { sized = true; note(''); requestAnimationFrame(fit); } });
  stream.addEventListener('ended', (e) => { note(JSON.parse(e.data), true); stream.close(); });
  // A reconnect replays what is kept, so the screen is cleared first.
  stream.addEventListener('open', () => { term.reset(); hide(); sized = false; });
  stream.onerror = () => note('Reconnecting to onecrew…');
  term.onData((data) => { for (let i = 0; i < data.length; i += 4000) send('input', { data: data.slice(i, i + 4000) }); });
  window.addEventListener('resize', fit);
}).catch(() => note('Not signed in. Run ui open in the terminal.'));
`;
