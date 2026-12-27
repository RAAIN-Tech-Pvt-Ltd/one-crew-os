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
import { BAD_ADDRESS, refusalStatus, requestAddress } from '../core/request-address.ts';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname } from 'node:path';
import { ChatService, type ChatOptions } from '../core/chat/service.ts';
import { resolve as personOf, type Resolved } from '../core/company/people.ts';
import { adoptCompany, codeMatches, firstRun, hostState } from '../core/host/first-run.ts';
import { Assistants, type RunCrew } from '../core/host/assistants.ts';
import { useDriveKey } from '../core/host/drive-key.ts';
import { ghAsync, GitHubWork, type Gh } from '../core/host/github-work.ts';
import { Members, members as memberList, type Launch } from '../core/host/members.ts';
import { Briefings } from '../core/host/briefings.ts';
import { jobResult } from '../core/results/here.ts';
import { Results } from '../core/results/server.ts';
import { packsAt, storeAt } from '../core/roles/service.ts';
import { SignIns } from '../core/host/sign-in.ts';
import { repoCopies } from '../core/host/repos.ts';
import { appendAudit, auditFile } from '../core/hub/audit.ts';
import { createHubHandler, SIGN_IN_STATE, type HubContext, type OneClick } from '../core/hub/server.ts';
import { sessionRule } from '../core/hub/session-rule.ts';
import { brandPage } from '../core/brand-page.ts';
import { personAt, personToken, readApp } from '../core/host/github-app.ts';
import { checkSession, COOKIE_NAME, RateLimit, sameOrigin, sessionPerson, sessionsFile, sessionStart } from '../core/hub/sessions.ts';
import { Computers } from '../core/host/remote-runs.ts';
import { hostedApi, manages, type HostedApi } from './hosted-api.ts';
import { appFile, NOT_BUILT, sendFile, type WebAction } from './server.ts';
import { whereBadge } from '../core/places.ts';
import { newest } from '../core/update/releases.ts';
import { GitHubKeeper, type GiveToken } from '../core/host/github-app.ts';
import type { Fetch } from '../core/delivery/services.ts';
import { hookEnv } from '../core/host/chat-apps.ts';
import { useServerSecrets } from '../core/host/org-services.ts';
import type { DriveApi } from '../core/drive/api.ts';
import { ConnectDesk } from './connect.ts';
import { WebTerminal } from './terminal.ts';

const SETUP_COOKIE = '__Host-onecrew-setup';
const SETUP_MS = 60 * 60_000;
/** The terminal waits for a newer sign-in; the page offers one, and nobody is signed out for it. */
class ConfirmFirst extends Error {}
const MAX_BODY = 64 * 1024;
const SIGN_IN = /^\/api\/sign-in\/(view|start|code|cancel)$/;
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
const HEADERS = {
  'strict-transport-security': 'max-age=31536000', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin',
  'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'self' https://github.com; frame-ancestors 'none'",
};
const PAGES = ['/inbox', '/documents', '/access', '/people', '/decisions', '/work', '/pipeline', '/pulls', '/qa', '/quality', '/projects', '/connections', '/briefings', '/jobs', '/agent-runs', '/settings', '/server'];
/** The assistants' records in the company repository: for those who run the company or audit it. */
const RECORDS = ['/roles', '/runs'];
/** In the menu, and opened on each person's own computer: the accounts it posts to are signed in there. The other pages show what GitHub and the server hold; code and live agent sessions are never here. */
/** How a workspace stands, with its cases, environments and open bugs. */
const MAX_REPORT = 512 * 1024;

export interface HostedOptions extends HubContext {
  /** Replaced in tests: the company Drive. */
  drive?: () => DriveApi;
  /** Where people's own server accounts live, for their unattended jobs. */
  people: string;
  appDirs?: string[];
  /** `false` keeps onecrew's own screen off for everyone; sign-ins still run. */
  terminal?: boolean;
  /** Replaced in tests. */
  screen?: () => Launch;
  log?: (t: string) => void;
  /** How long a computer's request for a waiting question is held open. */
  holdMs?: number;
  /** Replaced in tests. */
  chat?: Partial<ChatOptions>;
  chatFetch?: Fetch;
  members?: Members;
  gh?: Gh;
  giveToken?: GiveToken;
  runCrew?: RunCrew;
  signIns?: SignIns;
}

export interface Hosted { assistants: Assistants; handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>; start: () => void; stop: () => Promise<void>; chat: ChatService; members: Members }

export function createHosted(o: HostedOptions): Hosted {
  const now = o.now ?? Date.now;
  const host = new URL(o.origin).host;
  const oneClick = (): OneClick | undefined => {
    const a = readApp(o.home);
    return a && { at: (state, challenge) => personAt(a, o.origin, state, challenge), token: async (code, verifier) => (await personToken(a, o.origin, code, verifier, o.http, now())).token };
  };
  const hub = createHubHandler({ ...o, oneClick, get env() { return hookEnv(o.home, o.env); }, linked: (who, via) => { const p = personOf(o.root, who); if (p) api.save(p, `Linked ${who} in ${via}`); } });
  const audit = auditFile(o.home), sessions = sessionsFile(o.home);
  const secret = randomBytes(32);
  const csrfOf = (id: string): string => createHmac('sha256', secret).update(id).digest('base64url');
  const from = (req: IncomingMessage): string => (o.clientAddress?.(req) ?? req.socket.remoteAddress ?? 'unknown').slice(0, 80);
  const note = (who: string, what: string, outcome: 'ok' | 'refused', at: string, detail?: string): void => { appendAudit(audit, { who, what, scope: 'company', outcome, from: at, ...(detail ? { detail } : {}) }, now()); };

  // The copies are listed again for every question, so one added on the page is searched at once.
  const chat = new ChatService({ root: o.root, home: o.home, server: true, reports: o.folder, clock: now, gh: o.gh ?? ghAsync, get repos() { return repoCopies(o.home); }, ...o.chat });
  const members = o.members ?? new Members({ root: o.root, home: o.home, people: o.people, ...(o.log ? { log: o.log } : {}) });
  const computers = new Computers(now);
  useDriveKey(o.home);
  useServerSecrets(o.home);
  const assistants = new Assistants({ root: o.root, home: o.home, now, ...(o.runCrew ? { run: o.runCrew } : {}), ...(o.log ? { log: o.log } : {}) });
  const github = new GitHubWork({ root: o.root, now, ...(o.gh ? { gh: o.gh } : {}) });
  const keeper = new GitHubKeeper({ home: o.home, now, givePerson: (id, token) => members.takeGitHub(id, token), ...(o.http ? { http: o.http } : {}), ...(o.giveToken ? { give: o.giveToken } : {}), ...(o.log ? { log: o.log } : {}) });
  const desk: ConnectDesk = new ConnectDesk({
    root: o.root, home: o.home, origin: o.origin, keeper, now, company: () => hostState(o.root).company ?? '', mayConnect: (id) => { members.member(id); },
    changed: (who, said) => { api.signInsChanged(); api.save(who, said); }, ...(o.http ? { http: o.http } : {}),
  });
  const results = new Results({
    root: o.root, home: o.home, now, members: () => memberList(o.home).map((m) => m.id), history: (id) => members.runs(id), mayRead: (p) => manages(p) || p.authority === 'auditor',
    items: () => { const w = { root: o.root, home: o.home }; return { items: storeAt(w).items(), titles: Object.fromEntries(packsAt(w).packs.map((x) => [x.name, x.title])) }; },
    issue: (p, repo, title, body) => github.openIssue(p, { repo, title: title.slice(0, 250), body, type: 'task' }),
    ...(o.log ? { log: o.log } : {}), desk: { ...(o.chatFetch ? { fetch: o.chatFetch } : {}), get env() { return hookEnv(o.home, o.env); } },
  });
  const briefings = new Briefings({ root: o.root, home: o.home, now, chat, ...(o.log ? { log: o.log } : {}), deliver: async (who, r, title) => { const p = personOf(o.root, who); if (p) await results.send(p, { ...jobResult(r), title: r.outcome === 'failed' ? `${title}: not written` : title }); } });
  const api: HostedApi = hostedApi({ briefings, desk, keeper, root: o.root, home: o.home, origin: o.origin, chat, members, computers, assistants, github, results, people: o.people, now, ...(o.gh ? { gh: o.gh } : {}), ...(o.drive ? { drive: o.drive } : {}), ...(o.chatFetch ? { chatFetch: o.chatFetch } : {}) });

  // ---- terminals ----------------------------------------------------------------------------------------------------
  const terminals = new Map<string, WebTerminal>();
  /** Whether whoever opened a terminal may still use it: signed in, still working here, and for the server's own still running it. */
  function stillOpen(key: string): boolean {
    const at = key.lastIndexOf(':'), id = key.slice(0, at), who = sessionPerson(sessions, o.root, id, now());
    if (now() - (setupSessions.get(id) ?? -Infinity) < SETUP_MS) return true;
    const p = who === undefined ? undefined : personOf(o.root, who);
    return p !== undefined && p.employee.status === 'active' && (key.startsWith('my-', at + 1) || manages(p));
  }
  const closeTerminal = (key: string): void => { const t = terminals.get(key); terminals.delete(key); void t?.stop(); };
  const signIns = o.signIns ?? new SignIns({ ended: () => api.signInsChanged() });
  function launchFor(what: string, p: Resolved | undefined, session: string): Launch {
    if (what === 'server-github' && (!p || manages(p))) return api.githubSignIn();
    if (!p) throw new Error('sign in first');
    const own = what === 'server-chat' ? 'chat' : /^server-agent-([\w-]{1,30})$/.exec(what)?.[1];
    if (own && manages(p)) return api.agentSignIn(own);
    if (what === 'my-github' || what === 'my-claude' || what === 'my-codex') return members.signIn(p.employee.id, what.slice(3));
    if ((what === 'screen' || what === 'panel') && manages(p) && o.terminal !== false) {
      if (now() - (sessionStart(sessions, o.root, session, now()) ?? -Infinity) > sessionRule(o.root).fresh) throw new ConfirmFirst('It has been a while since you signed in. Confirm it is you, and the terminal opens. You stay signed in.');
      const l = (o.screen ?? api.screen)();
      // Under a page the screen leaves out the menu the page already has.
      return what === 'panel' ? { ...l, env: { ...l.env, ONECREW_EMBEDDED: '1' } } : l;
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
    if (f === 'not-built') return plain(res, 503, NOT_BUILT);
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
      return { code: refusalStatus(e), body: { error: (e as Error).message } };
    }
  }

  /** A person's own computer sends their sign-in in a header, which no page of another site can do for them. */
  const byComputer = (req: IncomingMessage): boolean => req.headers.authorization !== undefined && req.headers.origin === undefined && req.headers.cookie === undefined;

  /** The checks every write passes: this site's own page, the session's token, and JSON. */
  function allowedWrite(req: IncomingMessage, res: ServerResponse, session: string): boolean {
    if (req.method !== 'POST') { plain(res, 405, 'not allowed'); return false; }
    if (byComputer(req)) return String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json') || (plain(res, 415, 'send application/json'), false);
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
      if (ready && !person && !path.startsWith('/app/assets/')) return reply(res, 303, '', 'text/plain', { location: path.length > 5 ? `/?back=${encodeURIComponent(path + url.search)}` : '/' });
      return serveApp(path === '/app' ? '/app/' : path, res, Boolean(person && manages(person) && o.terminal !== false));
    }
    if (!ready) {
      const id = cookie(req, SETUP_COOKIE);
      return firstRequests(req, res, url, id !== undefined && now() - (setupSessions.get(id) ?? -Infinity) < SETUP_MS ? id : undefined, at);
    }
    if (!person || !session) return plain(res, 401, 'not signed in');
    const terminal = /^\/api\/terminal\/(stream|input|resize)$/.exec(path)?.[1];
    if (terminal) return useTerminal(req, res, url, terminal, person, session, at);
    return signedIn(req, res, url, path, person, session, at);
  }

  /** What someone signed in reads and does, in the browser here or from their own computer. */
  async function signedIn(req: IncomingMessage, res: ServerResponse, url: URL, path: string, person: Resolved, session: string, at: string): Promise<void> {
    const me = person.employee.id, away = byComputer(req);
    const step = SIGN_IN.exec(path)?.[1];
    if (step) return signIn(req, res, url, step, person, session, at);
    const all = api.forPerson(person, session);
    // Connecting a service comes back from its site to a browser signed in here, so it is not offered from a computer.
    const mine = away ? { ...all, actions: Object.fromEntries(Object.entries(all.actions).filter(([n]) => !['connect-start', 'connect-mine', 'social-connect'].includes(n))) } : all;
    if (req.method === 'GET') {
      const name = path.slice('/api/'.length);
      if (name === 'session') {
        return reply(res, 200, {
          csrf: away ? '' : csrfOf(session), ...(away ? { reads: Object.keys(mine.endpoints) } : {}), actions: Object.entries(mine.actions).map(([n, a]) => ({ name: n, confirm: a.confirm === true })),
          ...(manages(person) && newest({ home: o.home }) ? { update: newest({ home: o.home }) } : {}), where: whereBadge({ server: o.origin }), host: { ready: true, company: hostState(o.root).company ?? '', you: me, authority: person.authority, pages: [...PAGES, ...(manages(person) || person.authority === 'auditor' ? RECORDS : []), ...(all.media ? ['/posts'] : []), ...(manages(person) ? ['/setup', '/models'] : [])] },
        });
      }
      const picture = /^media\/([\w-]+\.[a-z0-9]{2,5})$/.exec(name)?.[1], kept = picture ? mine.media?.(picture) : undefined;
      if (kept) return sendFile(req, res, kept, HEADERS);
      const read = Object.hasOwn(mine.endpoints, name) ? mine.endpoints[name] : undefined;
      if (!read) return plain(res, 404, 'This is not on the company server. Open it on your own computer.');
      try { return reply(res, 200, await read(url.searchParams)); } catch (e) { return plain(res, refusalStatus(e), (e as Error).message); }
    }
    if (!allowedWrite(req, res, session)) return;
    const name = path.slice('/api/action/'.length), key = String(req.headers['idempotency-key'] ?? '');
    if (!/^[\w.-]{8,100}$/.test(key)) return plain(res, 400, 'send an Idempotency-Key header');
    if (!writeLimit.allow(me, now())) return plain(res, 429, 'too many changes at once; wait a minute');
    const action = Object.hasOwn(mine.actions, name) ? mine.actions[name] : undefined;
    if (!action) { note(me, `web ${name}`, 'refused', at, 'not open to them'); return reply(res, 404, { error: 'You cannot do that on the company server.' }); }
    let body: Record<string, unknown>;
    try { body = await readBody(req, name === 'document-save' ? 1_000_000 : undefined); } catch (e) { return plain(res, 400, (e as Error).message); }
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
        res.end(`event: ${e instanceof ConfirmFirst ? 'confirm' : 'ended'}\ndata: ${JSON.stringify((e as Error).message)}\n\n`);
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
    // A permission taken away counts for a terminal that is open already, not only for the next one.
    if (terminals.has(key) && !stillOpen(key)) { closeTerminal(key); note(who, `terminal ${kind}`, 'refused', at, 'no longer open to them'); return plain(res, 403, 'that terminal is not open to you'); }
    const t = terminals.get(key);
    const ok = t === undefined ? false : what === 'input' ? typeof b.data === 'string' && await t.write(kind, b.data) : await t.resize(kind, Number(b.cols), Number(b.rows));
    res.writeHead(ok ? 204 : 409, HEADERS).end();
  }

  /** A sign-in the page draws itself: started, read until it ends, given a code, or left. */
  async function signIn(req: IncomingMessage, res: ServerResponse, url: URL, step: string, person: Resolved | undefined, session: string, at: string): Promise<void> {
    const what = url.searchParams.get('for') ?? '', key = `${session}:${what}`, who = person?.employee.id ?? 'setup';
    if (step === 'view') return reply(res, 200, signIns.view(key) ?? { state: 'failed', problem: 'Start the sign-in again.' });
    if (!allowedWrite(req, res, session)) return;
    try {
      if (step === 'cancel') { signIns.cancel(key); return reply(res, 200, { state: 'failed' }); }
      if (step === 'code') { const b = await readBody(req); return reply(res, 200, signIns.answer(key, String(b.code ?? ''))); }
      if (what === 'screen' || what === 'panel') throw new Error('that is not a sign-in');
      const l = launchFor(what, person, session);
      note(who, `sign-in ${what}`, 'ok', at);
      return reply(res, 200, await signIns.start(key, l));
    } catch (e) {
      note(who, `sign-in ${what.slice(0, 40)}`, 'refused', at, (e as Error).message);
      return reply(res, 200, { state: 'failed', problem: (e as Error).message });
    }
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
    const step = SIGN_IN.exec(path)?.[1];
    if (step) return signIn(req, res, url, step, undefined, session, at);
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
      reply(res, refusalStatus(e), { error: (e as Error).message });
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

  /** The pages here, used from the person's own computer: `read/<name>`, `do/<name>` and `sign-in/<step>`. */
  async function fromComputer(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (!byComputer(req)) return plain(res, 403, 'this address is for a computer, not a page');
    const session = /^Bearer ([\w-]{20,100})$/.exec(req.headers.authorization ?? '')?.[1];
    const person = hostState(o.root).ready ? checkSession(sessions, o.root, session, now()) : undefined;
    if (!person || !session) return reply(res, 401, { error: 'not signed in' });
    const [, kind, name] = /^\/api\/app\/(read|do|sign-in)\/([\w-]+)$/.exec(url.pathname) ?? [];
    if (!kind || (kind === 'read') !== (req.method === 'GET') && kind !== 'sign-in') return reply(res, 404, { error: 'not found' });
    return signedIn(req, res, url, kind === 'read' ? `/api/${name}` : kind === 'do' ? `/api/action/${name}` : `/api/sign-in/${name}`, person, session, from(req));
  }

  /** The browser comes back from GitHub, Google or Slack. */
  async function returned(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (req.method !== 'GET') return plain(res, 405, 'not allowed');
    // The session's cookie is never sent with a request that another site starts, so this page asks once more by itself.
    if (url.searchParams.get('here') !== '1') {
      url.searchParams.set('here', '1');
      const again = `${url.pathname}${url.search}`.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
      return reply(res, 200, brandPage({ title: 'One moment', body: `<h1>One moment</h1><p class="muted">You are back from the other page, and this finishes by itself.</p><p><a class="button secondary" href="${again}">Continue</a></p>`, icon: '/favicon.ico', head: `<meta http-equiv="refresh" content="0;url=${again}">` }), 'text/html; charset=utf-8', { 'referrer-policy': 'no-referrer' });
    }
    if (url.pathname === '/connect/person' && url.searchParams.get('state')?.startsWith(SIGN_IN_STATE)) return hub(req, res);
    const session = cookie(req, COOKIE_NAME), person = session ? checkSession(sessions, o.root, session, now()) : undefined;
    if (!person || !session) return reply(res, 303, '', 'text/plain', { location: '/' });
    if (url.pathname === '/connect/social') {
      let said = '', ok = true;
      try { const finish = api.forPerson(person, session).social; if (!finish) throw new Error('you may not connect the company\'s social accounts'); said = await finish(url.toString()); } catch (e) { ok = false; said = (e as Error).message; }
      note(person.employee.id, 'connect social', ok ? 'ok' : 'refused', from(req), ok ? undefined : said);
      return reply(res, 303, '', 'text/plain', { location: `/app/connections?tab=company&part=social&${ok ? 'connected' : 'problem'}=${encodeURIComponent(said.slice(0, 300))}` });
    }
    const what = url.pathname.slice('/connect/'.length), r = await desk.back(what, url.searchParams, person, session, manages(person));
    const n = desk.note(person.employee.id);
    note(person.employee.id, `connect ${what.slice(0, 20)}`, n?.ok === false ? 'refused' : 'ok', from(req), n?.ok === false ? n.text : undefined);
    reply(res, 303, '', 'text/plain', { location: r.to });
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = requestAddress(req, o.origin);
      if (!url) return plain(res, 400, BAD_ADDRESS);
      const path = url.pathname;
      if (path === '/healthz') return plain(res, 200, 'ok');
      if (req.headers.host !== host) return plain(res, 421, 'wrong Host header');
      if (path === '/favicon.ico' && req.method === 'GET') return reply(res, 200, readFileSync(new URL('../../brand-icon.png', import.meta.url)), 'image/png');
      const bearer = req.headers.authorization !== undefined;
      if (bearer && ['/api/asks', '/api/asks/done', '/api/computer', '/api/computer/done'].includes(path)) return await computer(req, res, path);
      if (bearer && path.startsWith('/api/app/')) return await fromComputer(req, res, url);
      const ready = hostState(o.root).ready;
      if (path === '/' && req.method === 'GET') {
        if (!ready) return reply(res, 303, '', 'text/plain', { location: '/app/' });
        if (checkSession(sessions, o.root, cookie(req, COOKIE_NAME), now())) return reply(res, 303, '', 'text/plain', { location: '/app/inbox' });
      }
      const mine = path === '/app' || path.startsWith('/app/') || (!bearer && (path.startsWith('/api/action/') || path.startsWith('/api/terminal/') || path.startsWith('/api/sign-in/') || (path.startsWith('/api/') && req.method === 'GET')));
      if (mine) return await app(req, res, url);
      if (ready && /^\/connect\/(github|installed|person|google|slack|social)$/.test(path)) return await returned(req, res, url);
      // Signing in needs an owner and a sign-in app; until then the address leads to setup.
      if (!ready) return plain(res, 503, 'this server is not set up yet');
      return await hub(req, res);
    } catch (e) {
      o.log?.(`a request failed: ${(e as Error).message}`);
      if (!res.headersSent) plain(res, 500, 'the server could not answer'); else res.end();
    }
  }

  let timer: NodeJS.Timeout | undefined, watch: NodeJS.Timeout | undefined;
  return {
    handle, chat, members, assistants,
    start: () => {
      members.start();
      assistants.start();
      results.start();
      briefings.serve();
      keeper.start();
      timer = setInterval(() => {
        try { api.refresh(); } catch (e) { o.log?.(`bringing the copies up to date failed: ${(e as Error).message}`); }
        signIns.keep((k) => { const id = k.slice(0, k.lastIndexOf(':')); return setupSessions.has(id) || sessionStart(sessions, o.root, id, now()) !== undefined; });
      }, 15 * 60_000);
      timer.unref();
      // A terminal ends with the sign-in it was opened with, and with the permission it needs, also while nobody types.
      watch = setInterval(() => { for (const k of [...terminals.keys()]) if (!stillOpen(k)) closeTerminal(k); }, 10_000);
      watch.unref();
    },
    stop: async () => { clearInterval(timer); clearInterval(watch); signIns.stop(); keeper.stop(); assistants.stop(); results.stop(); briefings.stop(); members.stop(); await Promise.all([...terminals.values()].map((t) => t.stop())); },
  };
}
