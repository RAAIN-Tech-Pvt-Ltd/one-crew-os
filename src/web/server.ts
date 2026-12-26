/**
 * The local web interface, slice 1: a read-only status view the daemon hosts on 127.0.0.1.
 * Nothing leaves the machine: the server binds localhost only, the first sign-in needs a one-time token the
 * `onecrew ui start` command prints, and every later request needs the session cookie that sign-in set.
 */
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CompanyView } from '../core/host/company-view.ts';
import type { WhereBadge } from '../core/places.ts';
import { panelOf, terminalAsset, terminalPage, type WebTerminal } from './terminal.ts';
import { SESSIONS_SCRIPT } from './sessions-page.ts';
import { APP_LANDING, isPage, pageHtml, pagesAsset } from './pages.ts';

/**
 * The web application's built files: build/web-app in the repository (npm run web:build), web-app/ beside the
 * compiled engine in the package. The first that exists is served.
 */
const APP_DIRS = ['../../build/web-app/', '../../web-app/'].map((p) => fileURLToPath(new URL(p, import.meta.url)));
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };

/** The file the app's address names, or the app's page for an address the app routes itself; none when not built. */
export function appFile(pathname: string, dirs: string[] = APP_DIRS): { file: string; index: boolean } | 'not-built' {
  const dir = dirs.find((d) => existsSync(join(d, 'index.html')));
  if (!dir) return 'not-built';
  const rel = normalize(decodeURIComponent(pathname.replace(/^\/app\/?/, '')));
  if (rel && !rel.startsWith('..') && !rel.includes(`${sep}..`)) {
    const file = join(dir, rel);
    // join() rewrites the separators, so the folder is compared in the same form: on Windows a '/' never matched.
    if (file.startsWith(join(dir, sep)) && existsSync(file) && statSync(file).isFile()) return { file, index: false };
  }
  return { file: join(dir, 'index.html'), index: true };
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const COOKIE = 'onecrew_web';

export interface Screen { next: (after: number) => { jpeg: Buffer; at: number } | undefined; over: () => boolean }
/** A moving picture as it is recorded: `next` gives the bytes since the last look, `over` says that none will follow. */
export interface Tape { next: () => Buffer | undefined; over: () => boolean }

export interface WebHostOptions {
  /** The real terminal screen; when given, it is the main page and the status view moves to /status. */
  terminal?: WebTerminal;
  /** Where the product runs, for the badge at the top of every page. */
  where?: () => WhereBadge;
  /** A newer version of the product, for the button at the top of every page. */
  update?: () => string | undefined;
  /** The data endpoints the browser may read, by name. A name outside this map is a 404, not a leak. */
  endpoints: Record<string, (query: URLSearchParams) => Promise<unknown> | unknown>;
  /**
   * Live streams the browser may follow, by name, at `/api/<name>/stream`. Each read answers with the items after a
   * number and whether the stream is over; the server sends new ones as they appear and drops a client that is gone.
   * A client that reconnects sends `Last-Event-ID` (or `after`) and gets what it missed first.
   */
  streams?: Record<string, (query: URLSearchParams, after: number) => { items: { seq: number }[]; done: boolean }>;
  /** Finds a file the pages show, such as a picture or a video, by kind and name at `/api/<kind>/<name>`. A name it does not know is a 404. */
  files?: Record<string, (name: string) => { file: string; type: string } | undefined>;
  /**
   * A screen that is being filmed, by name, at `/api/<name>`: motion JPEG, which an `<img>` shows as it comes. `next` gives
   * a picture newer than a time, `over` says that none will follow.
   */
  screens?: Record<string, (query: URLSearchParams) => Screen>;
  /** A recording that is being made, by name, at `/api/<name>`, for a page that decodes it itself. */
  tapes?: Record<string, (query: URLSearchParams) => Tape>;
  /** Actions the browser may run with POST, by name. A name outside this map is a 404. Each runs the same core call the terminal does. */
  actions?: Record<string, WebAction>;
  /** The company server this computer is signed in to: its pages can be shown in place of this computer's. */
  company?: Pick<CompanyView, 'address' | 'ask'>;
  /** Written for every action that ran or was refused, so a write always leaves a record. */
  audit?: (entry: { action: string; outcome: 'ok' | 'error' | 'unconfirmed'; detail?: string }) => void;
  /** Written when the server starts or stops. */
  log?: (text: string) => void;
  /** Where sign-in lands; `/` (the terminal, or the status view) when not given. */
  landing?: string;
  /**
   * Serve the web application at /app when it is built, and send the older pages and / to it; the terminal page then
   * moves to /terminal. Off by default, so a host without it keeps the pages as they were.
   */
  app?: boolean;
  /** Where the built web application is looked for; the repository's build folder and the package's by default. */
  appDirs?: string[];
}

/** What a daemon passes to the one that follows it, so that open pages carry on. */
export interface Handover { port: number; sessions: [string, { at: number; csrf: string; company?: boolean }][] }

/** A file, or the part of it a video player asks for. */
export function sendFile(req: IncomingMessage, res: ServerResponse, m: { file: string; type: string }, headers: Record<string, string> = {}): void {
  const size = statSync(m.file).size;
  const r = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ''));
  const from = r ? Number(r[1]) : 0, to = r?.[2] ? Math.min(Number(r[2]), size - 1) : size - 1;
  if (from > to) { res.writeHead(416, { 'content-range': `bytes */${size}` }); res.end(); return; }
  res.writeHead(r ? 206 : 200, { ...headers, 'content-type': m.type, 'content-length': to - from + 1, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", ...(r ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}) });
  createReadStream(m.file, { start: from, end: to }).on('error', () => res.destroy()).pipe(res);
}

export interface WebAction {
  run: (body: Record<string, unknown>) => Promise<unknown> | unknown;
  /** True for anything that stops work or changes state the person may not expect: the request must carry `confirm: true`. */
  confirm?: boolean;
}

const MAX_BODY = 16 * 1024;
const MAX_REPLAYS = 200;

interface Session { at: number; csrf: string; /** The pages show the company server's data, not this computer's. */ company?: boolean }
interface Reply { code: number; text: string }

export interface WebInfo {
  running: boolean;
  port?: number;
  url?: string;
}

export class WebHost {
  private server: Server | null = null;
  private port = 0;
  private token = '';
  private sessions = new Map<string, Session>();
  private replays = new Map<string, Promise<Reply>>();
  private readonly opts: WebHostOptions;

  constructor(opts: WebHostOptions) {
    this.opts = opts;
  }

  info(): WebInfo {
    return this.server && this.port ? { running: true, port: this.port, url: `http://127.0.0.1:${this.port}` } : { running: false };
  }

  /** Starts on the given port, or on a free one. Returns the sign-in URL that carries the one-time token. */
  start(port = 0, from?: Handover): Promise<WebInfo> {
    if (this.server) {
      // Already running: report the same address, with a fresh sign-in token (the earlier one may be spent).
      this.token = randomBytes(24).toString('base64url');
      return Promise.resolve({ ...this.info(), url: `${this.info().url}/login?token=${this.token}` });
    }
    return new Promise((resolveStarted, rejectStarted) => {
      const server = createServer((req, res) => void this.serve(req, res));
      server.on('error', (err) => rejectStarted(err));
      // 127.0.0.1 only: the product's data stays on this machine; there is no reason to listen on a network address.
      server.listen(port, '127.0.0.1', () => {
        const address = server.address();
        if (!address || typeof address === 'string') { rejectStarted(new Error('could not read the chosen port')); return; }
        this.server = server;
        this.port = address.port;
        for (const [id, s] of from?.sessions ?? []) this.sessions.set(id, s);
        this.token = randomBytes(24).toString('base64url');
        this.opts.log?.(`local web listening on ${this.info().url}`);
        resolveStarted({ running: true, port: this.port, url: `http://127.0.0.1:${this.port}/login?token=${this.token}` });
      });
    });
  }

  handOver(): Handover | undefined {
    return this.server ? { port: this.port, sessions: [...this.sessions] } : undefined;
  }

  async stop(): Promise<WebInfo> {
    if (!this.server) return { running: false };
    const server = this.server;
    this.server = null;
    this.sessions.clear();
    this.replays.clear();
    this.token = '';
    await this.opts.terminal?.stop();
    // Browsers and fetch keep connections alive; close() waits for them, so drop them first.
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    this.opts.log?.('local web stopped');
    return { running: false };
  }

  private session(req: IncomingMessage): string | null {
    const header = req.headers.cookie ?? '';
    for (const part of header.split(';')) {
      const [name, ...rest] = part.trim().split('=');
      if (name !== COOKIE) continue;
      const id = rest.join('=');
      const found = this.sessions.get(id);
      if (!found) return null;
      if (Date.now() - found.at > SESSION_TTL_MS) { this.sessions.delete(id); return null; }
      found.at = Date.now();
      return id;
    }
    return null;
  }

  /** One-time token exchange: a correct token mints a session cookie; the token itself is then forgotten. */
  private signIn(url: URL, res: ServerResponse): void {
    const given = Buffer.from(url.searchParams.get('token') ?? '');
    const expected = Buffer.from(this.token);
    // Once used the token is empty, and an empty one must not match it.
    if (!expected.length || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('the sign-in token is wrong or already used; run: onecrew ui start');
      return;
    }
    const id = randomBytes(24).toString('base64url');
    this.sessions.set(id, { at: Date.now(), csrf: randomBytes(24).toString('base64url') });
    this.token = '';
    res.writeHead(303, {
      'set-cookie': `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_MS / 1000}`,
      location: this.opts.landing ?? '/',
    });
    res.end();
  }

  /** Server-sent events: what the client has not seen, then each new item, ordered by number and never repeated. */
  private follow(req: IncomingMessage, res: ServerResponse, query: URLSearchParams, read: NonNullable<WebHostOptions['streams']>[string]): void {
    let after = Number(req.headers['last-event-id'] ?? query.get('after')) || 0;
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
    let ticks = 0;
    const frame = (...lines: string[]): string => `${lines.join('\n')}\n\n`;
    const send = (): void => {
      try {
        const { items, done } = read(query, after);
        for (const item of items) { res.write(frame(`id: ${item.seq}`, `data: ${JSON.stringify(item)}`)); after = item.seq; }
        if (done) { res.write(frame('event: end', 'data: {}')); clearInterval(timer); res.end(); return; }
        // A comment line keeps an idle connection from being dropped by a proxy.
        if (++ticks % 30 === 0) res.write(frame(': keep-alive'));
      } catch (err) { res.write(frame('event: error', `data: ${JSON.stringify({ message: (err as Error).message })}`)); clearInterval(timer); res.end(); }
    };
    const timer = setInterval(send, 500);
    req.on('close', () => clearInterval(timer));
    send();
  }

  /** Both names a browser may use for this server. Any other Host is a DNS-rebinding attempt or a misrouted request. */
  private hostAllowed(host: string | undefined): boolean {
    return host === `127.0.0.1:${this.port}` || host === `localhost:${this.port}`;
  }

  private originAllowed(origin: string): boolean {
    return origin === `http://127.0.0.1:${this.port}` || origin === `http://localhost:${this.port}`;
  }

  private serve(req: IncomingMessage, res: ServerResponse): void {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'same-origin');
    if (!this.hostAllowed(req.headers.host)) return this.plain(res, 421, 'wrong Host header; use the address onecrew ui start prints');
    const origin = req.headers.origin;
    if (origin !== undefined && !this.originAllowed(origin)) return this.plain(res, 403, 'wrong Origin header');
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.port}`);
    if (req.method === 'POST' && url.pathname.startsWith('/api/action/')) return this.act(req, res, url.pathname.slice('/api/action/'.length), origin);
    if (req.method === 'POST' && url.pathname.startsWith('/api/sign-in/')) return this.signInThere(req, res, url, origin);
    if (req.method === 'POST' && this.opts.terminal && url.pathname.startsWith('/api/terminal/')) return this.type(req, res, url.pathname.slice('/api/terminal/'.length), origin);
    if (req.method !== 'GET') { res.writeHead(405).end(); return; }
    if (url.pathname === '/login') return this.signIn(url, res);
    if (!this.server) { res.writeHead(503).end(); return; }
    // The browser asks for the tab icon by itself; it is the product's public icon, so no session is needed.
    if (url.pathname === '/favicon.ico') {
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=86400' });
      res.end(readFileSync(new URL('../../brand-icon.png', import.meta.url)));
      return;
    }
    // With the web application built, the older pages and the main page lead to it; the terminal page is /terminal.
    const app = this.opts.app === true && appFile('/app/', this.opts.appDirs) !== 'not-built';
    if (app && (url.pathname === '/' || isPage(url.pathname))) {
      if (!this.session(req)) return this.plain(res, 401, 'not signed in; run: onecrew ui start, and open the link it prints');
      res.writeHead(302, { location: `/app${url.pathname === '/' ? '/inbox' : url.pathname}${url.search}` }).end();
      return;
    }
    if (url.pathname === '/terminal' && this.opts.terminal) {
      if (!this.session(req)) return this.plain(res, 401, 'not signed in; run: onecrew ui start, and open the link it prints');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'" });
      res.end(terminalPage());
      return;
    }
    if (this.opts.app === true && (url.pathname === '/app' || url.pathname.startsWith('/app/'))) {
      if (!this.session(req)) return this.plain(res, 401, 'not signed in; run: onecrew ui start, and open the link it prints');
      let found: ReturnType<typeof appFile>;
      try { found = appFile(url.pathname, this.opts.appDirs); } catch { return this.plain(res, 400, 'bad address'); }
      if (found === 'not-built') return this.plain(res, 503, 'the web app is not built; run: npm run web:build');
      const type = TYPES[extname(found.file)] ?? 'application/octet-stream';
      // Script and style come from this server only; the terminal sets inline styles, so styles may be inline.
      const csp = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
      if (found.index) {
        // The company server's pages leave out the terminal, which is this computer's.
        const via = this.showing(this.session(req)!);
        const html = readFileSync(found.file, 'utf8').replace('<html lang="en">', via ? `<html lang="en" data-host="1" data-via="${via.replace(/["&<]/g, '')}" data-terminal="0">` : `<html lang="en" data-terminal="${this.opts.terminal ? '1' : '0'}">`);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': csp });
        res.end(html);
        return;
      }
      res.writeHead(200, { 'content-type': type + (type.startsWith('text/') ? '; charset=utf-8' : ''), 'cache-control': url.pathname.startsWith('/app/assets/') ? 'max-age=31536000, immutable' : 'no-cache' });
      res.end(readFileSync(found.file));
      return;
    }
    const asset = pagesAsset(url.pathname);
    if (asset) { res.writeHead(200, { 'content-type': `${asset.type}; charset=utf-8`, 'cache-control': 'no-cache' }); res.end(asset.body); return; }
    if (isPage(url.pathname)) {
      if (!this.session(req)) return this.plain(res, 401, 'not signed in; run: onecrew ui start, and open the link it prints');
      // Script and style come from this server only, so nothing a role read can run as code on the page.
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
      res.end(pageHtml(url.pathname, { terminal: Boolean(this.opts.terminal) }));
      return;
    }
    if (url.pathname === '/' || url.pathname === '/status') {
      if (!this.session(req)) return this.plain(res, 401, 'not signed in; run: onecrew ui start, and open the link it prints');
      const live = url.pathname === '/' && this.opts.terminal;
      // The page's own script carries a number made for this answer, so no other script on it runs.
      const once = randomBytes(18).toString('base64url');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `default-src 'self'; ${live ? '' : `script-src 'nonce-${once}'; base-uri 'none'; form-action 'none'; `}style-src 'self' 'unsafe-inline'; frame-ancestors 'none'` });
      res.end(live ? terminalPage() : page(once));
      return;
    }
    if (this.opts.terminal) {
      const asset = terminalAsset(url.pathname);
      if (asset) { res.writeHead(200, { 'content-type': `${asset.type}; charset=utf-8` }); res.end(asset.body); return; }
      if (url.pathname === '/api/terminal/stream') {
        const id = this.session(req);
        if (!id) return this.plain(res, 401, 'not signed in');
        this.opts.audit?.({ action: 'terminal', outcome: 'ok' });
        const own = panelOf(id, url.searchParams.get('for'));
        void this.opts.terminal.watch(own.id, res, own.panel);
        return;
      }
    }
    const followed = /^\/api\/([\w-]+)\/stream$/.exec(url.pathname);
    if (followed) {
      if (!this.session(req)) return this.plain(res, 401, 'not signed in');
      const read = this.opts.streams?.[followed[1]!];
      if (!read) return this.plain(res, 404, `no stream '${followed[1]}'`);
      this.follow(req, res, url.searchParams, read);
      return;
    }
    if (url.pathname === '/api/session') {
      const id = this.session(req);
      if (!id) return this.plain(res, 401, 'not signed in');
      if (this.showing(id)) { void this.sessionThere(res, id); return; }
      const actions = Object.entries(this.opts.actions ?? {}).map(([name, a]) => ({ name, confirm: a.confirm === true }));
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      const update = this.opts.update?.();
      res.end(JSON.stringify({ csrf: this.sessions.get(id)!.csrf, actions, ...(update ? { update } : {}), ...(this.opts.where ? { where: this.opts.where() } : {}), ...(this.opts.company?.address() ? { view: { address: this.opts.company.address(), on: false } } : {}) }));
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      const id = this.session(req), there = /^\/api\/(sign-in\/)?([\w-]+)$/.exec(url.pathname);
      if (id && url.pathname === '/api/company-waiting') { void this.waitingThere(res); return; }
      if (id && there && this.showing(id)) { void this.pass(res, 'GET', `${there[1] ?? 'read/'}${there[2]}${url.search}`); return; }
    }
    const watched = url.pathname.slice('/api/'.length), screen = this.opts.screens?.[watched], tape = this.opts.tapes?.[watched];
    if (screen || tape) {
      if (!this.session(req)) return this.plain(res, 401, 'not signed in');
      try { if (screen) this.show(req, res, screen(url.searchParams)); else this.roll(req, res, tape!(url.searchParams)); } catch (e) { return this.plain(res, 404, (e as Error).message); }
      return;
    }
    const kept = /^\/api\/([\w-]+)\/(.+)$/.exec(url.pathname), find = kept ? this.opts.files?.[kept[1]!] : undefined;
    if (find) {
      if (!this.session(req)) return this.plain(res, 401, 'not signed in');
      let name = '';
      try { name = decodeURIComponent(kept![2]!); } catch { /* not a name */ }
      const m = find(name);
      if (!m) return this.plain(res, 404, 'no such file');
      sendFile(req, res, m);
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      if (!this.session(req)) return this.plain(res, 401, 'not signed in');
      const name = url.pathname.slice('/api/'.length);
      const read = this.opts.endpoints[name];
      if (!read) return this.plain(res, 404, `no data endpoint '${name}'`);
      Promise.resolve()
        .then(() => read(url.searchParams))
        .then((data) => { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data, null, 2)); })
        .catch((err: Error) => this.plain(res, 500, err.message));
      return;
    }
    this.plain(res, 404, 'not found');
  }

  /** The company server whose pages this browser shows now. */
  private showing(id: string): string | undefined { return this.sessions.get(id)?.company ? this.opts.company?.address() : undefined; }

  private async pass(res: ServerResponse, method: 'GET' | 'POST', path: string, body?: unknown, key?: string): Promise<void> {
    const a = await this.opts.company!.ask(method, path, body, key);
    let data = false;
    try { JSON.parse(a.text); data = true; } catch { /* words */ }
    // A write is answered with JSON on every path, so the page can say why it was refused.
    if (!data && method === 'POST') { data = true; a.text = JSON.stringify({ error: a.text }); }
    res.writeHead(a.status, { 'content-type': data ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end(a.text);
  }

  /** What the person may do on the company server, under this browser's own token. */
  private async sessionThere(res: ServerResponse, id: string): Promise<void> {
    const address = this.showing(id)!, a = await this.opts.company!.ask('GET', 'read/session'), csrf = this.sessions.get(id)?.csrf ?? '';
    let s: Record<string, unknown> | undefined;
    if (a.status === 200) { try { s = JSON.parse(a.text) as Record<string, unknown>; } catch { /* not ours */ } }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(s ? { ...s, csrf, view: { address, on: true } } : { csrf, actions: [], view: { address, on: true, problem: a.status === 200 ? 'It did not answer as a company server.' : a.text } }));
  }

  /** How many findings wait on the company server, for the switch. A server that is away counts nothing. */
  private async waitingThere(res: ServerResponse): Promise<void> {
    const a = this.opts.company?.address() ? await this.opts.company.ask('GET', 'read/inbox') : undefined;
    let waiting = 0;
    try { waiting = a?.status === 200 ? (JSON.parse(a.text) as { items: { status: string }[] }).items.filter((i) => i.status === 'open').length : 0; } catch { /* nothing to count */ }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ waiting }));
  }

  private signInThere(req: IncomingMessage, res: ServerResponse, url: URL, origin: string | undefined): void {
    const id = this.mayWrite(req, res, origin);
    if (!id) return;
    const step = /^\/api\/(sign-in\/(?:start|code|cancel))$/.exec(url.pathname)?.[1];
    if (!step || !this.showing(id)) return this.plain(res, 404, 'not found');
    this.body(req, res, (b) => void this.pass(res, 'POST', step + url.search, b));
  }

  private show(req: IncomingMessage, res: ServerResponse, s: Screen): void {
    res.writeHead(200, { 'content-type': 'multipart/x-mixed-replace; boundary=frame', 'cache-control': 'no-store', connection: 'close' });
    let after = 0;
    this.feed(req, res, 100, () => {
      const f = s.next(after);
      if (!f) return s.over() ? 'over' : undefined;
      after = f.at;
      return Buffer.concat([Buffer.from(`--frame\r\ncontent-type: image/jpeg\r\ncontent-length: ${f.jpeg.length}\r\n\r\n`), f.jpeg, Buffer.from('\r\n')]);
    }, '--frame--\r\n');
  }

  private roll(req: IncomingMessage, res: ServerResponse, t: Tape): void {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', connection: 'close' });
    res.flushHeaders();
    this.feed(req, res, 40, () => t.next() ?? (t.over() ? 'over' : undefined));
  }

  /** Sends what there is, again and again. A viewer that cannot keep up is not asked for, and nothing is kept for it. */
  private feed(req: IncomingMessage, res: ServerResponse, everyMs: number, next: () => Buffer | 'over' | undefined, last?: string): void {
    const tick = (): void => {
      if (res.writableNeedDrain) return;
      const b = next();
      if (b === 'over') { clearInterval(timer); res.end(last); } else if (b) res.write(b);
    };
    const timer = setInterval(tick, everyMs);
    for (const s of [req, res]) s.on('close', () => clearInterval(timer));
    tick();
  }

  /**
   * A write. It needs the session cookie, a same-origin Origin, the session's CSRF token, a JSON body and an
   * Idempotency-Key; a repeated key gets the stored answer instead of running the action again.
   */
  private act(req: IncomingMessage, res: ServerResponse, name: string, origin: string | undefined): void {
    const id = this.mayWrite(req, res, origin);
    if (!id) return;
    const key = String(req.headers['idempotency-key'] ?? '');
    if (!/^[\w.-]{8,100}$/.test(key)) return this.plain(res, 400, 'send an Idempotency-Key header (8 to 100 letters, digits, . _ -)');
    if (name === 'company-view' && this.opts.company) {
      return this.body(req, res, (b) => {
        if (b.on === true && !this.opts.company!.address()) return this.reply(res, 409, { error: 'Connect this computer to the company server first.' });
        this.sessions.get(id)!.company = b.on === true;
        this.reply(res, 200, { ok: true, result: { on: b.on === true } });
      });
    }
    if (this.showing(id)) {
      return this.body(req, res, (b) => { this.opts.audit?.({ action: `${name} on the company server`, outcome: 'ok' }); void this.pass(res, 'POST', `do/${name}`, b, key); });
    }
    const action = this.opts.actions?.[name];
    if (!action) return this.plain(res, 404, `no action '${name}'`);

    this.body(req, res, (body) => {
      const replayKey = `${id}:${name}:${key}`;
      let reply = this.replays.get(replayKey);
      if (!reply) {
        reply = this.runAction(name, action, body);
        this.replays.set(replayKey, reply);
        if (this.replays.size > MAX_REPLAYS) this.replays.delete(this.replays.keys().next().value!);
      }
      void reply.then((r) => {
        res.writeHead(r.code, { 'content-type': 'application/json; charset=utf-8' });
        res.end(r.text);
      });
    });
  }

  private reply(res: ServerResponse, code: number, body: unknown): void {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  }

  /** The session a write comes from: signed in, from this site's own page, with its token and JSON. Refuses otherwise. */
  private mayWrite(req: IncomingMessage, res: ServerResponse, origin: string | undefined): string | undefined {
    const no = (code: number, why: string): undefined => { this.plain(res, code, why); };
    const id = this.session(req);
    if (!id) return no(401, 'not signed in');
    if (origin === undefined) return no(403, 'a write needs an Origin header');
    const csrf = Buffer.from(String(req.headers['x-onecrew-csrf'] ?? '')), expected = Buffer.from(this.sessions.get(id)!.csrf);
    if (csrf.length !== expected.length || !timingSafeEqual(csrf, expected)) return no(403, 'missing or wrong CSRF token');
    if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) return no(415, 'send application/json');
    return id;
  }

  private body(req: IncomingMessage, res: ServerResponse, then: (b: Record<string, unknown>) => void): void {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { tooBig = true; return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) return this.plain(res, 413, 'request body too large');
      let body: Record<string, unknown>;
      try {
        const parsed: unknown = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
        body = parsed as Record<string, unknown>;
      } catch { return this.plain(res, 400, 'the body must be a JSON object'); }
      then(body);
    });
  }

  /** Keys and size for the terminal: the same session, origin and CSRF checks as any write. */
  private type(req: IncomingMessage, res: ServerResponse, what: string, origin: string | undefined): void {
    const id = this.mayWrite(req, res, origin);
    if (!id) return;
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => { size += c.length; if (size <= MAX_BODY * 2) chunks.push(c); });
    req.on('end', () => {
      if (size > MAX_BODY * 2) return this.plain(res, 413, 'request body too large');
      let body: { data?: unknown; cols?: unknown; rows?: unknown };
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as typeof body; } catch { return this.plain(res, 400, 'the body must be a JSON object'); }
      const to = panelOf(id, new URL(req.url ?? '/', 'http://x').searchParams.get('for')).id;
      const done = what === 'input' && typeof body?.data === 'string' ? this.opts.terminal!.write(to, body.data)
        : what === 'resize' ? this.opts.terminal!.resize(to, Number(body?.cols), Number(body?.rows)) : Promise.resolve(false);
      void done.then((ok) => { res.writeHead(ok ? 204 : 409).end(); });
    });
  }

  private async runAction(name: string, action: WebAction, body: Record<string, unknown>): Promise<Reply> {
    if (action.confirm && body.confirm !== true) {
      this.opts.audit?.({ action: name, outcome: 'unconfirmed' });
      return { code: 409, text: JSON.stringify({ error: `'${name}' changes what is running; send confirm: true to proceed` }) };
    }
    try {
      const result = await action.run(body);
      this.opts.audit?.({ action: name, outcome: 'ok' });
      return { code: 200, text: JSON.stringify({ ok: true, result: result ?? null }) };
    } catch (err) {
      const detail = (err as Error).message;
      this.opts.audit?.({ action: name, outcome: 'error', detail });
      return { code: 500, text: JSON.stringify({ error: detail }) };
    }
  }

  private plain(res: ServerResponse, code: number, text: string): void {
    res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(text);
  }
}

/** Read-only status shell: slice 1 shows what is running; parity with the terminal is gh-62. */
function page(once: string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>OneCrew OS</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 24px; color: #1a1a1a; background: #fafafa; }
  h1 { font-size: 20px; } .muted { color: #666; font-size: 13px; }
  table { border-collapse: collapse; margin-top: 12px; }
  td, th { padding: 6px 14px; border-bottom: 1px solid #e2e2e2; text-align: left; font-size: 14px; }
  .running { color: #0a7d32; font-weight: 600; } .stopped { color: #999; } .waiting { color: #b45309; font-weight: 600; } .failed { color: #b91c1c; font-weight: 600; }
  #runlog { background: #fff; border: 1px solid #e2e2e2; padding: 10px 12px; overflow: auto; max-height: 40vh; font: 12px ui-monospace, Menlo, Consolas, monospace; white-space: pre-wrap; }
  td button { font: inherit; }
</style></head>
<body>
<p><a href="${APP_LANDING}">Open the app</a></p>
<h1>OneCrew OS — workspace status</h1>
<p class="muted">read-only first slice; actions arrive with the next slices</p>
<div id="root">loading…</div>
<div id="approvals"></div>
<div id="sessions"></div>
<div id="automations"></div>
<div id="notices"></div>
<div id="jobusage"></div>
<div id="jobaudit"></div>
<h3>agent runs</h3>
<div id="runbar"></div>
<div id="runs"></div>
<pre id="runlog" class="muted" hidden></pre>
<div id="jobs"></div>
<div id="cmds"></div>
<script nonce="${once}">
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
fetch('/api/commands').then(r => r.ok ? r.json() : Promise.reject(r.status)).then(d => {
  const all = d.commands ?? [];
  const box = document.getElementById('cmds');
  const render = (q) => {
    const t = q.trim().toLowerCase();
    const hits = all.filter(c => !t || c.command.includes(t) || c.description.toLowerCase().includes(t));
    box.innerHTML = '<h3>commands ' + (t ? 'matching “' + esc(t) + '”' : '(' + all.length + ')') + '</h3>' +
      '<input id="cmd-q" type="search" placeholder="search commands…" value="' + esc(t ? q : '') + '" aria-label="Search commands">' +
      '<table><tbody>' + hits.map(c => '<tr><td><strong>' + esc(c.command) + '</strong></td><td>' + esc(c.description) + '</td></tr>').join('') + '</tbody></table>' +
      (hits.length ? '' : '<p class="muted">nothing matches “' + esc(q) + '”.</p>');
    const input = document.getElementById('cmd-q');
    input.addEventListener('input', () => render(input.value));
    if (t) input.focus();
  };
  render('');
}).catch(() => { /* the command list is optional */ });
fetch('/api/status').then(r => r.ok ? r.json() : Promise.reject(r.status)).then(s => {
  const rows = (s.entries ?? []).map(e =>
    '<tr><td class="' + (e.state === 'running' ? 'running' : 'stopped') + '">' + esc(e.state) + '</td><td>' + esc(e.name) + '</td><td>' + esc(e.project) + '</td></tr>').join('');
  const projects = (s.projects ?? []).map(p => '<li>' + esc(p.name) + '</li>').join('');
  document.getElementById('root').innerHTML =
    '<p>workspace: ' + esc(s.root) + '</p>' +
    '<table><tr><th>state</th><th>entry</th><th>project</th></tr>' + (rows || '<tr><td colspan=3>nothing started</td></tr>') + '</table>' +
    '<h3>projects</h3><ul>' + projects + '</ul>';
}).catch(e => { document.getElementById('root').textContent = 'could not load status (' + e + ')'; });
// Agent runs: the same records the terminal reads. Follow opens a live stream of the run's events,
// served by the daemon: the history first, then each new event as it is written, and the stream ends with the run.
const final = ['COMPLETED', 'FAILED', 'CANCELLED', 'BLOCKED'];
const toneOf = (s) => s === 'WAITING_FOR_APPROVAL' ? 'waiting' : final.includes(s) ? 'stopped' : 'running';
const vTone = (v) => v === 'VERIFIED' ? 'running' : v === 'FAILED' ? 'failed' : 'stopped';
const followBox = document.getElementById('runlog');
const follow = (id) => {
  followBox.hidden = false;
  followBox.textContent = 'following ' + id + '\\n';
  const es = new EventSource('/api/runs/stream?id=' + encodeURIComponent(id) + '&after=0');
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    const d = ev.data || {};
    const said = ev.type === 'stage' ? d.stage + (d.ok ? ' done' : ' failed') + (d.model ? ' with ' + d.model : '') + (d.account ? ' on ' + d.account : '') + (d.note ? ': ' + d.note : '') : d.detail || d.activity || d.command || d.text || d.to;
    followBox.textContent += '#' + ev.seq + '  ' + ev.type + (said ? '  ' + String(said) : '') + '\\n';
  };
  es.addEventListener('end', () => { es.close(); followBox.textContent += 'the run has ended.\\n'; });
  followBox.textContent += 'streaming.\\n';
};
fetch('/api/notices').then(r => r.ok ? r.json() : Promise.reject(r.status)).then(d => {
  const list = d.notices ?? [];
  document.getElementById('notices').innerHTML = list.length
    ? '<h3>what your jobs told you</h3><table><tr><th>when</th><th>job</th><th>outcome</th><th>said</th></tr>' + list.map(n =>
      '<tr><td>' + esc(new Date(n.at).toLocaleString()) + '</td><td>' + esc(n.job) + '</td><td class="' + (n.outcome === 'failed' || n.outcome === 'timeout' ? 'failed' : 'running') + '">' + esc(n.outcome) + (n.read ? '' : ' <b>new</b>') + '</td><td>' + esc(n.text) + '</td></tr>').join('') + '</table>'
    : '';
}).catch(() => { /* the notices are optional */ });
fetch('/api/jobusage').then(r => r.ok ? r.json() : Promise.reject(r.status)).then(d => {
  const list = d.jobs ?? [];
  document.getElementById('jobusage').innerHTML = list.length
    ? '<h3>what your jobs ran and cost (last ' + esc(d.days) + ' days)</h3><table><tr><th>job</th><th>runs</th><th>passed</th><th>found</th><th>failed</th><th>waiting</th><th>ran on</th><th>accounts</th><th>reported</th><th>estimated</th></tr>' + list.map(u =>
      '<tr><td>' + esc(u.job) + '</td><td>' + esc(u.runs) + '</td><td>' + esc(u.passed) + '</td><td>' + esc(u.found) + '</td><td>' + esc(u.failed + u.timeout) + '</td><td>' + esc(u.waiting) + '</td><td>' + esc(u.runners.join(', ')) + '</td><td>' + esc(u.accounts.join(', ')) + '</td><td>$' + esc(u.costReported.toFixed(2)) + '</td><td>$' + esc(u.costEstimated.toFixed(2)) + (u.unpriced ? ' + ' + esc(u.unpriced) + ' unpriced' : '') + '</td></tr>').join('') + '</table>'
    : '';
}).catch(() => { /* the job usage is optional */ });
fetch('/api/jobaudit').then(r => r.ok ? r.json() : Promise.reject(r.status)).then(d => {
  const list = d.runs ?? [];
  document.getElementById('jobaudit').innerHTML = list.length
    ? '<h3>job runs and what they changed</h3><table><tr><th>when</th><th>job</th><th>outcome</th><th>ran on</th><th>changed</th><th>went to</th></tr>' + list.map(a =>
      '<tr><td>' + esc(new Date(a.at).toLocaleString()) + '</td><td>' + esc(a.job) + '</td><td>' + esc(a.outcome) + '</td><td>' + esc(a.runner) + '</td><td>' + esc(a.files.length ? a.files.length + ' file(s): ' + a.files.slice(0, 3).join(', ') : 'nothing') + '</td><td>' + esc(a.pullRequest ? 'draft PR ' + a.pullRequest : a.delivered || '') + '</td></tr>').join('') + '</table>'
    : '';
}).catch(() => { /* the job audit is optional */ });
const groups = ['active', 'approval', 'blocked', 'completed', 'failed'];
const groupLabel = { active: 'running', approval: 'awaiting approval', blocked: 'blocked', completed: 'completed', failed: 'failed or cancelled' };
const runBar = document.getElementById('runbar');
runBar.innerHTML = '<span id="runcounts" class="muted"></span> <select id="rungroup"><option value="">all runs</option>' + groups.map(g => '<option value="' + g + '">' + groupLabel[g] + '</option>').join('') + '</select> <input id="runsearch" placeholder="search runs" size="24">';
const loadRuns = () => {
  const q = new URLSearchParams();
  const g = document.getElementById('rungroup').value;
  const t = document.getElementById('runsearch').value.trim();
  if (g) q.set('state', g);
  if (t) q.set('q', t);
  return fetch('/api/runs?' + q).then(r => r.ok ? r.json() : Promise.reject(r.status)).then(d => {
    const runs = d.runs ?? [];
    const s = d.summary ?? {};
    document.getElementById('runcounts').textContent = groups.map(x => (s[x] ?? 0) + ' ' + groupLabel[x]).join(' · ');
    const rows = runs.map(run =>
      '<tr><td class="' + toneOf(run.state) + '">' + esc(run.state) + '</td><td>' + esc(run.id) + '</td><td>' + esc(run.provider) + '</td><td>' + esc(String(run.request ?? '').split('\\n')[0].slice(0, 80)) + '</td><td>' + esc(run.activity) + '</td><td class="' + vTone(run.verification.state) + '" title="' + esc(run.verification.why) + '">' + esc(run.verification.state) + '</td><td><button data-run="' + esc(run.id) + '">follow</button></td></tr>').join('');
    document.getElementById('runs').innerHTML = rows
      ? '<table><tr><th>state</th><th>run</th><th>provider</th><th>request</th><th>activity</th><th>verified</th><th></th></tr>' + rows + '</table>'
      : '<p class="muted">' + (g || t ? 'no run matches.' : 'no agent runs recorded yet.') + '</p>';
    for (const b of document.querySelectorAll('#runs button[data-run]')) b.addEventListener('click', () => follow(b.getAttribute('data-run')));
  }).catch(() => { /* the runs view is optional */ });
};
// Requests waiting for a person. Allow and Refuse are the only answers offered here; anything else is answered in the terminal.
const loadApprovals = () => fetch('/api/approvals').then(r => r.ok ? r.json() : Promise.reject(r.status)).then(d => {
  const list = d.approvals ?? [];
  document.getElementById('approvals').innerHTML = list.length
    ? '<h3>waiting for you</h3><table><tr><th>workspace</th><th>session</th><th>agent</th><th>asks to use</th><th>what</th><th></th></tr>' + list.map((a, i) =>
      '<tr><td>' + esc(a.here === false ? a.name : 'this one') + '</td><td>' + esc(a.session) + '</td><td>' + esc(a.provider + '/' + a.account) + '</td><td>' + esc(a.tool) + (a.tier === 'high' ? ' <b class="failed">high risk</b>' : '') + '</td><td>' + esc(a.detail) + '</td><td><button data-ask="' + i + '" data-answer="yes">allow once</button> <button data-ask="' + i + '" data-answer="no">refuse</button></td></tr>').join('') + '</table>'
    : '';
  for (const b of document.querySelectorAll('#approvals button[data-ask]')) b.addEventListener('click', () => { const a = list[Number(b.getAttribute('data-ask'))]; answerApproval(a.session, b.getAttribute('data-answer'), a.workspace); });
}).catch(() => { /* the approval list is optional */ });
const answerApproval = async (session, answer, workspace) => {
  const info = await (await fetch('/api/session')).json();
  const r = await fetch('/api/action/approve', { method: 'POST', headers: { 'content-type': 'application/json', 'x-onecrew-csrf': info.csrf, 'idempotency-key': 'approve-' + Date.now() + '-' + Math.random().toString(36).slice(2) }, body: JSON.stringify({ session, answer, workspace, confirm: true }) });
  if (!r.ok) alert('not answered: ' + (await r.text()));
  loadApprovals();
};
loadApprovals();
setInterval(loadApprovals, 5000);
document.getElementById('rungroup').addEventListener('change', loadRuns);
document.getElementById('runsearch').addEventListener('input', loadRuns);
loadRuns();
${SESSIONS_SCRIPT}
fetch('/api/automations').then(r => r.ok ? r.json() : Promise.reject(r.status)).then(d => {
  const rows = d.rows ?? [];
  document.getElementById('automations').innerHTML = rows.length ? '<h3>automations</h3><pre>' + rows.slice(1).map(r => esc(r.text)).join('\\n') + '</pre>' : '';
}).catch(() => { /* the automations view is optional */ });
fetch('/api/jobs').then(r => r.ok ? r.json() : Promise.reject(r.status)).then(d => {
  const rows = (d.entries ?? []).map(j =>
    '<tr><td class="' + (j.state === 'running' ? 'running' : 'stopped') + '">' + esc(j.state) + '</td><td>' + esc(j.id) + '</td><td>' + esc(j.owner) + '</td><td>' + esc(j.last ?? '—') + '</td><td class="muted">' + esc(j.stop) + '</td></tr>').join('');
  document.getElementById('jobs').innerHTML =
    '<h3>background work</h3>' + (rows ? '<table><tr><th>state</th><th>id</th><th>owner</th><th>last</th><th>stop it with</th></tr>' + rows + '</table>' : '<p class="muted">nothing runs in the background.</p>');
}).catch(() => { /* the jobs view is optional */ });
</script>
</body></html>`;
}
