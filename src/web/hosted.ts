/**
 * The web app on a company server: one address everyone in the company uses, over TLS, signed in with GitHub. It stands
 * in front of the hub's own handler, which keeps sign-in, phones, reports and the audit trail; this adds the app's pages.
 *
 * What each person sees and may do is in `hosted-api.ts`, read again on every request. Projects, coding sessions, files,
 * git, QA and releases stay on each person's own computer and are not reachable here at all.
 *
 * Terminals here run one named thing each: a coding agent's or GitHub's own sign-in, so nobody has to log in to the
 * server for it, and onecrew's own screen for a company owner or administrator who signed in within ten minutes.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname } from 'node:path';
import { ChatService, type ChatOptions } from '../core/chat/service.ts';
import { resolve as personOf, type Resolved } from '../core/company/people.ts';
import { adoptCompany, codeMatches, firstRun, hostState } from '../core/host/first-run.ts';
import { Members, type Launch } from '../core/host/members.ts';
import { repoCopies } from '../core/host/repos.ts';
import { appendAudit, auditFile } from '../core/hub/audit.ts';
import { createHubHandler, type HubContext } from '../core/hub/server.ts';
import { checkSession, COOKIE_NAME, RateLimit, sameOrigin, sessionsFile, sessionStart } from '../core/hub/sessions.ts';
import { Computers } from '../core/host/remote-runs.ts';
import { hostedApi, manages } from './hosted-api.ts';
import { appFile, type WebAction } from './server.ts';
import { WebTerminal } from './terminal.ts';

const SETUP_COOKIE = '__Host-onecrew-setup';
const SETUP_MS = 60 * 60_000;
/** ADR 0013: a terminal needs a sign-in this recent. */
const FRESH_MS = 10 * 60_000;
const MAX_BODY = 64 * 1024;
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
const HEADERS = {
  'strict-transport-security': 'max-age=31536000', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin',
  'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};
const PAGES = ['/server', '/pipeline', '/people', '/decisions', '/work'];
/** How a workspace stands, with its cases, environments and open bugs. */
const MAX_REPORT = 512 * 1024;

export interface HostedOptions extends HubContext {
  /** Where people's own server accounts live, for their unattended jobs. */
  people: string;
  appDirs?: string[];
  /** `false` keeps onecrew's own screen off for everyone; sign-ins still run. */
  terminal?: boolean;
  log?: (t: string) => void;
  /** How long a computer's request for a waiting question is held open. */
  holdMs?: number;
  /** Replaced in tests. */
  chat?: Partial<ChatOptions>;
  members?: Members;
}

export interface Hosted { handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>; start: () => void; stop: () => Promise<void>; chat: ChatService; members: Members }

export function createHosted(o: HostedOptions): Hosted {
  const now = o.now ?? Date.now;
  const host = new URL(o.origin).host;
  const hub = createHubHandler(o);
  const audit = auditFile(o.home), sessions = sessionsFile(o.home);
  const secret = randomBytes(32);
  const csrfOf = (id: string): string => createHmac('sha256', secret).update(id).digest('base64url');
  const from = (req: IncomingMessage): string => (o.clientAddress?.(req) ?? req.socket.remoteAddress ?? 'unknown').slice(0, 80);
  const note = (who: string, what: string, outcome: 'ok' | 'refused', at: string, detail?: string): void => { appendAudit(audit, { who, what, scope: 'company', outcome, from: at, ...(detail ? { detail } : {}) }, now()); };

  // The copies are listed again for every question, so one added on the page is searched at once.
  const chat = new ChatService({ root: o.root, home: o.home, server: true, reports: o.folder, clock: now, get repos() { return repoCopies(o.home); }, ...o.chat });
  const members = o.members ?? new Members({ root: o.root, home: o.home, people: o.people, ...(o.log ? { log: o.log } : {}) });
  const computers = new Computers(now);
  const api = hostedApi({ root: o.root, home: o.home, origin: o.origin, chat, members, computers, now });

  // ---- terminals ----------------------------------------------------------------------------------------------------
  const terminals = new Map<string, WebTerminal>();
  function launchFor(what: string, p: Resolved | undefined, session: string): Launch {
    if (what === 'server-github' && (!p || manages(p))) return api.githubSignIn();
    if (!p) throw new Error('sign in first');
    if (what === 'server-chat' && manages(p)) return api.chatSignIn();
    if (what === 'my-github' || what === 'my-claude' || what === 'my-codex') return members.signIn(p.employee.id, what.slice(3));
    if (what === 'screen' && manages(p) && o.terminal !== false) {
      if (now() - (sessionStart(sessions, session, now()) ?? 0) > FRESH_MS) throw new Error('The terminal needs a sign-in from the last 10 minutes. Sign out, sign in again, and open it.');
      return api.screen();
    }
    throw new Error('that terminal is not open to you');
  }

  // ---- requests -----------------------------------------------------------------------------------------------------
  const setupSessions = new Map<string, number>();
  const codeLimit = new RateLimit(5, 60_000);
  const writeLimit = new RateLimit(240, 60_000);
  const replays = new Map<string, Promise<{ code: number; body: unknown }>>();
  const cookie = (req: IncomingMessage, name: string): string | undefined => (req.headers.cookie ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
  const reply = (res: ServerResponse, code: number, body: unknown, type = 'application/json', extra: Record<string, string> = {}): void => {
    res.writeHead(code, { ...HEADERS, 'content-type': type, 'cache-control': 'no-store', ...extra });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const plain = (res: ServerResponse, code: number, t: string): void => reply(res, code, t, 'text/plain; charset=utf-8');
  const readBody = (req: IncomingMessage, limit = MAX_BODY): Promise<Record<string, unknown>> => new Promise((ok, no) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => { size += c.length; if (size > limit) { no(new Error('too large')); req.destroy(); } else parts.push(c); });
    req.on('error', no);
    req.on('end', () => {
      try {
        const v: unknown = parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {};
        if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('not an object');
        ok(v as Record<string, unknown>);
      } catch { no(new Error('the body must be a JSON object')); }
    });
  });
  const same = (a: string, b: string): boolean => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

  function serveApp(path: string, res: ServerResponse, terminal: boolean): void {
    let f: ReturnType<typeof appFile>;
    try { f = appFile(path, o.appDirs); } catch { return plain(res, 400, 'bad address'); }
    if (f === 'not-built') return plain(res, 503, 'the web app is not built; run: npm run web:build');
    const type = TYPES[extname(f.file)] ?? 'application/octet-stream';
    if (f.index) return reply(res, 200, readFileSync(f.file, 'utf8').replace('<html lang="en">', `<html lang="en" data-host="1" data-terminal="${terminal ? '1' : '0'}">`), type);
    reply(res, 200, readFileSync(f.file), type, { 'cache-control': path.startsWith('/app/assets/') ? 'max-age=31536000, immutable' : 'no-cache' });
  }

  async function run(a: WebAction, b: Record<string, unknown>, who: string, name: string, at: string): Promise<{ code: number; body: unknown }> {
    if (a.confirm && b.confirm !== true) return { code: 409, body: { error: `'${name}' needs confirm: true` } };
    try {
      const result = await a.run(b);
      note(who, `web ${name}`, 'ok', at);
      return { code: 200, body: { ok: true, result: result ?? null } };
    } catch (e) {
      note(who, `web ${name}`, 'refused', at, (e as Error).message);
      return { code: 500, body: { error: (e as Error).message } };
    }
  }

  /** The checks every write passes: this site's own page, the session's token, and JSON. */
  function allowedWrite(req: IncomingMessage, res: ServerResponse, session: string): boolean {
    if (req.method !== 'POST') { plain(res, 405, 'not allowed'); return false; }
    if (!req.headers.origin || !sameOrigin(req.headers, o.origin)) { plain(res, 403, 'wrong Origin header'); return false; }
    if (!same(String(req.headers['x-onecrew-csrf'] ?? ''), csrfOf(session))) { plain(res, 403, 'missing or wrong CSRF token'); return false; }
    if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) { plain(res, 415, 'send application/json'); return false; }
    return true;
  }

  async function app(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const path = url.pathname, at = from(req), ready = hostState(o.root).ready;
    const session = ready ? cookie(req, COOKIE_NAME) : undefined;
    const person = session ? checkSession(sessions, o.root, session, now()) : undefined;
    if (req.method === 'GET' && (path === '/app' || path.startsWith('/app/'))) {
      // The built script and style hold nothing about the company; every page of it needs the sign-in.
      if (ready && !person && !path.startsWith('/app/assets/')) return reply(res, 303, '', 'text/plain', { location: '/' });
      return serveApp(path === '/app' ? '/app/' : path, res, Boolean(person && manages(person) && o.terminal !== false));
    }
    if (!ready) {
      const id = cookie(req, SETUP_COOKIE);
      return firstRequests(req, res, url, id !== undefined && now() - (setupSessions.get(id) ?? -Infinity) < SETUP_MS ? id : undefined, at);
    }
    if (!person || !session) return plain(res, 401, 'not signed in');
    const me = person.employee.id;
    const terminal = /^\/api\/terminal\/(stream|input|resize)$/.exec(path)?.[1];
    if (terminal) return useTerminal(req, res, url, terminal, person, session, at);
    const mine = api.forPerson(person);
    if (req.method === 'GET') {
      const name = path.slice('/api/'.length);
      if (name === 'session') {
        return reply(res, 200, {
          csrf: csrfOf(session), actions: Object.entries(mine.actions).map(([n, a]) => ({ name: n, confirm: a.confirm === true })),
          host: { ready: true, company: hostState(o.root).company ?? '', you: me, authority: person.authority, pages: [...PAGES, ...(manages(person) ? ['/setup'] : [])] },
        });
      }
      const read = Object.hasOwn(mine.endpoints, name) ? mine.endpoints[name] : undefined;
      if (!read) return plain(res, 404, 'This is not on the company server. Open it on your own computer.');
      try { return reply(res, 200, await read(url.searchParams)); } catch (e) { return plain(res, 500, (e as Error).message); }
    }
    if (!allowedWrite(req, res, session)) return;
    const name = path.slice('/api/action/'.length), key = String(req.headers['idempotency-key'] ?? '');
    if (!/^[\w.-]{8,100}$/.test(key)) return plain(res, 400, 'send an Idempotency-Key header');
    if (!writeLimit.allow(me, now())) return plain(res, 429, 'too many changes at once; wait a minute');
    const action = Object.hasOwn(mine.actions, name) ? mine.actions[name] : undefined;
    if (!action) { note(me, `web ${name}`, 'refused', at, 'not open to them'); return reply(res, 404, { error: 'You cannot do that on the company server.' }); }
    let body: Record<string, unknown>;
    try { body = await readBody(req); } catch (e) { return plain(res, 400, (e as Error).message); }
    const replay = `${session}:${name}:${key}`;
    let r = replays.get(replay);
    if (!r) {
      r = run(action, body, me, name, at);
      replays.set(replay, r);
      if (replays.size > 500) replays.delete(replays.keys().next().value!);
    }
    const done = await r;
    reply(res, done.code, done.body);
  }

  async function useTerminal(req: IncomingMessage, res: ServerResponse, url: URL, what: string, person: Resolved | undefined, session: string, at: string): Promise<void> {
    const kind = url.searchParams.get('for') ?? 'screen', key = `${session}:${kind}`, who = person?.employee.id ?? 'setup';
    if (what === 'stream') {
      if (req.method !== 'GET') return plain(res, 405, 'not allowed');
      let l: Launch;
      // Checked again at every opening, so a permission taken away closes the next one.
      try { l = launchFor(kind, person, session); } catch (e) {
        note(who, `terminal ${kind}`, 'refused', at, (e as Error).message);
        res.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
        res.end(`event: ended\ndata: ${JSON.stringify((e as Error).message)}\n\n`);
        return;
      }
      let t = terminals.get(key);
      if (!t) {
        t = new WebTerminal({ cwd: l.cwd, command: l.command, args: l.args, env: l.env, idleMs: 60_000 });
        terminals.set(key, t);
        note(who, `terminal ${kind}`, 'ok', at);
      }
      res.on('close', () => api.signInsChanged());
      return t.watch(kind, res);
    }
    if (!allowedWrite(req, res, session)) return;
    let b: Record<string, unknown>;
    try { b = await readBody(req); } catch (e) { return plain(res, 400, (e as Error).message); }
    const t = terminals.get(key);
    const ok = t === undefined ? false : what === 'input' ? typeof b.data === 'string' && await t.write(kind, b.data) : await t.resize(kind, Number(b.cols), Number(b.rows));
    res.writeHead(ok ? 204 : 409, HEADERS).end();
  }

  /** Before anyone can sign in: the installer's code opens setup, and setup is all there is. */
  async function firstRequests(req: IncomingMessage, res: ServerResponse, url: URL, session: string | undefined, at: string): Promise<void> {
    const path = url.pathname;
    if (req.method === 'GET' && path === '/api/session') {
      const s = hostState(o.root);
      return reply(res, 200, { csrf: session ? csrfOf(session) : '', actions: [], host: { ready: false, unlocked: Boolean(session), ...(session ? { company: s.company ?? '', owner: s.owner ?? '', github: (await api.signIns()).github } : {}) } });
    }
    if (path === '/api/action/host-unlock' && req.method === 'POST') {
      if (!req.headers.origin || !sameOrigin(req.headers, o.origin)) return plain(res, 403, 'wrong Origin header');
      // One limit for every address together: there is one code, and one person who has it.
      if (!codeLimit.allow('code', now())) return reply(res, 429, { error: 'Too many attempts. Wait a minute.' });
      const b = await readBody(req).catch((): Record<string, unknown> => ({}));
      if (!codeMatches(o.home, b.code)) {
        note('setup', 'setup code', 'refused', at);
        return reply(res, 403, { error: 'That is not the setup code. The server prints it when it starts, and keeps it in host/setup-code in its data folder.' });
      }
      const id = randomBytes(32).toString('base64url');
      setupSessions.set(id, now());
      note('setup', 'setup code', 'ok', at);
      return reply(res, 200, { ok: true, result: { said: 'Unlocked' } }, 'application/json', { 'set-cookie': `${SETUP_COOKIE}=${id}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${SETUP_MS / 1000}` });
    }
    if (!session) return plain(res, 401, 'this server is not set up yet; open it in a browser with the setup code');
    const terminal = /^\/api\/terminal\/(stream|input|resize)$/.exec(path)?.[1];
    if (terminal) return useTerminal(req, res, url, terminal, undefined, session, at);
    const adopt = path === '/api/action/host-adopt';
    if (!adopt && path !== '/api/action/host-first-run') return plain(res, 404, 'not found');
    if (!allowedWrite(req, res, session)) return;
    const what = adopt ? 'company repository' : 'first setup';
    try {
      const b = await readBody(req), t = (k: string): string => (typeof b[k] === 'string' ? (b[k] as string).trim() : '');
      const s = adopt ? adoptCompany(o.root, t('repo')) : await firstRun(o.root, o.home, { company: t('company'), login: t('login'), id: t('id'), email: t('email'), clientId: t('clientId') }, o.http);
      note('setup', what, 'ok', at, s.owner);
      if (s.ready) {
        const who = s.owner ? personOf(o.root, s.owner) : undefined;
        if (who) api.save(who, 'Set up the company server');
        setupSessions.clear();
      }
      reply(res, 200, { ok: true, result: { said: s.ready ? 'The server is set up. Sign in with GitHub.' : 'The company repository is here.' } });
    } catch (e) {
      note('setup', what, 'refused', at, (e as Error).message);
      reply(res, 500, { error: (e as Error).message });
    }
  }

  /** The computer of someone signed in asks for their waiting question and brings the answer. Bearer only, as the hub's API is. */
  async function computer(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const p = checkSession(sessions, o.root, /^Bearer ([\w-]{20,100})$/.exec(req.headers.authorization ?? '')?.[1], now());
    if (!p) return reply(res, 401, { error: 'not signed in' });
    const me = p.employee.id;
    if (req.method === 'POST' && path === '/api/asks/done') {
      let b: Record<string, unknown>;
      try { b = await readBody(req); } catch (e) { return reply(res, 400, { error: (e as Error).message }); }
      chat.settle(me, String(b.id ?? ''), { ...(typeof b.text === 'string' ? { text: b.text } : {}), ...(typeof b.error === 'string' ? { error: b.error } : {}) });
      return reply(res, 200, { kept: true });
    }
    if (req.method === 'POST' && path.startsWith('/api/computer')) {
      let b: Record<string, unknown>, id: string;
      try { b = await readBody(req, MAX_REPORT); if (path === '/api/computer/done') { computers.settle(me, b); return reply(res, 200, { kept: true }); } id = computers.report(me, b).id; } catch (e) { return reply(res, 400, { error: (e as Error).message }); }
      let left = false;
      res.on('close', () => { left = true; });
      for (let wait = o.holdMs ?? 10_000; !left; wait -= 500) {
        const t = computers.take(me, id);
        if (t || wait <= 0) { computers.touch(me, id); return reply(res, 200, t ?? {}); }
        await new Promise((ok) => { setTimeout(ok, 500).unref(); });
      }
      return;
    }
    if (req.method !== 'GET' || path !== '/api/asks') return reply(res, 404, { error: 'not found' });
    // Held open for a while, so an answer starts within a second of the question and not at the next poll.
    let gone = false;
    res.on('close', () => { gone = true; });
    for (let left = o.holdMs ?? 10_000; !gone; left -= 1000) {
      const q = chat.take(me);
      if (q || left <= 0) return reply(res, 200, q ?? {});
      await new Promise((ok) => { setTimeout(ok, 1000).unref(); });
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', o.origin), path = url.pathname;
      if (path === '/healthz') return plain(res, 200, 'ok');
      if (req.headers.host !== host) return plain(res, 421, 'wrong Host header');
      if (path === '/favicon.ico' && req.method === 'GET') return reply(res, 200, readFileSync(new URL('../../brand-icon.png', import.meta.url)), 'image/png');
      const bearer = req.headers.authorization !== undefined;
      if (bearer && ['/api/asks', '/api/asks/done', '/api/computer', '/api/computer/done'].includes(path)) return await computer(req, res, path);
      const ready = hostState(o.root).ready;
      if (path === '/' && req.method === 'GET') {
        if (!ready) return reply(res, 303, '', 'text/plain', { location: '/app/' });
        if (checkSession(sessions, o.root, cookie(req, COOKIE_NAME), now())) return reply(res, 303, '', 'text/plain', { location: '/app/server' });
      }
      const mine = path === '/app' || path.startsWith('/app/') || (!bearer && (path.startsWith('/api/action/') || path.startsWith('/api/terminal/') || (path.startsWith('/api/') && req.method === 'GET')));
      if (mine) return await app(req, res, url);
      // Signing in needs an owner and a sign-in app; until then the address leads to setup.
      if (!ready) return plain(res, 503, 'this server is not set up yet');
      return await hub(req, res);
    } catch (e) {
      o.log?.(`a request failed: ${(e as Error).message}`);
      if (!res.headersSent) plain(res, 500, 'the server could not answer'); else res.end();
    }
  }

  let timer: NodeJS.Timeout | undefined;
  return {
    handle, chat, members,
    start: () => {
      members.start();
      timer = setInterval(() => {
        try { api.refresh(); } catch (e) { o.log?.(`bringing the copies up to date failed: ${(e as Error).message}`); }
        // A session lasts eight hours at most; a terminal kept for one that ended is dropped with it.
        for (const [k, t] of terminals) { const id = k.slice(0, k.lastIndexOf(':')); if (!setupSessions.has(id) && sessionStart(sessions, id, now()) === undefined) { void t.stop(); terminals.delete(k); } }
      }, 15 * 60_000);
      timer.unref();
    },
    stop: async () => { clearInterval(timer); members.stop(); await Promise.all([...terminals.values()].map((t) => t.stop())); },
  };
}
