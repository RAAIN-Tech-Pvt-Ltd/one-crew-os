/**
 * The local web interface, slice 1: a read-only status view the daemon hosts on 127.0.0.1.
 * Nothing leaves the machine: the server binds localhost only, the first sign-in needs a one-time token the
 * `onecrew ui start` command prints, and every later request needs the session cookie that sign-in set.
 */
import { BAD_ADDRESS, refusalStatus, requestAddress } from '../core/request-address.ts';
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CompanyView } from '../core/host/company-view.ts';
import type { WhereBadge } from '../core/places.ts';
import { panelOf, terminalAsset, terminalPage, type WebTerminal } from './terminal.ts';
import { atPath } from '../core/places.ts';

/**
 * The web application's built files: build/web-app in the repository (npm run web:build), web-app/ beside the
 * compiled engine in the package. The first that exists is served.
 */
const APP_DIRS = ['../../build/web-app/', '../../web-app/'].map((p) => fileURLToPath(new URL(p, import.meta.url)));
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };

const SIGN_IN = 'You are not signed in here. Run onecrew ui start in a terminal, and open the link it prints.';
export const NOT_BUILT = 'The pages are not built in this copy of OneCrew OS. In its folder, run: npm install, then npm run web:build';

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
  /** The real terminal screen, at /terminal. */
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
      const server = createServer((req, res) => {
        // One request that goes wrong gets its answer; it never leaves a page waiting or stops the service.
        try { this.serve(req, res); } catch (e) { if (res.headersSent) res.destroy(); else this.plain(res, 500, (e as Error).message); }
      });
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
      location: '/',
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
    const url = requestAddress(req, `http://127.0.0.1:${this.port}`);
    if (!url) return this.plain(res, 400, BAD_ADDRESS);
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
    // The address alone opens the Inbox, and a page's own address opens it in the app. The terminal page is /terminal.
    if (url.pathname === '/' || atPath(url.pathname)) {
      if (!this.session(req)) return this.plain(res, 401, SIGN_IN);
      res.writeHead(302, { location: `/app${url.pathname === '/' ? '/inbox' : url.pathname}${url.search}` }).end();
      return;
    }
    if (url.pathname === '/terminal' && this.opts.terminal) {
      if (!this.session(req)) return this.plain(res, 401, SIGN_IN);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'" });
      res.end(terminalPage());
      return;
    }
    if (url.pathname === '/app' || url.pathname.startsWith('/app/')) {
      if (!this.session(req)) return this.plain(res, 401, SIGN_IN);
      let found: ReturnType<typeof appFile>;
      try { found = appFile(url.pathname, this.opts.appDirs); } catch { return this.plain(res, 400, 'bad address'); }
      if (found === 'not-built') return this.plain(res, 503, NOT_BUILT);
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
        .catch((err: Error) => this.plain(res, refusalStatus(err), err.message));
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
      return { code: refusalStatus(err), text: JSON.stringify({ error: detail }) };
    }
  }

  private plain(res: ServerResponse, code: number, text: string): void {
    res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(text);
  }
}
