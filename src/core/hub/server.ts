/**
 * The hub's network listener. It serves the hub's views and takes workspace reports from signed-in
 * people, over TLS only. It has no terminal, no file view and no way to run anything: the web terminal exists only on a
 * person's own machine.
 *
 * Before it listens, `listenerProblems` must come back empty: a certificate and a key the hub's account alone can read,
 * kept outside the company's repository; an active company owner in the registry; a GitHub sign-in app; and an https
 * address people reach it at. Nothing turns it on by itself.
 *
 * Browsers sign in with a cookie and every form post is checked against the hub's own origin. Programs (a reporting
 * machine, later the phone app) sign in through `/api/` with the same GitHub device flow and send the session as a
 * bearer token; a bearer token is accepted only under `/api/` and a cookie only outside it, so a page on another site
 * cannot ride a browser's cookie into the API.
 *
 * A phone pairs with a code from a signed-in computer (`/pair`, or `/api/pair/claim`) and gets a device session of its
 * own. It reads that person's Inbox (`/inbox`, or `GET /api/inbox`) and nothing else: not the company view, not
 * reports, not the audit trail, not another pairing.
 *
 * The phone's Alerts page is the one page with a script: it subscribes the phone to Web Push and registers a
 * service worker that shows each notification. A signed-in computer sends a notification through `/api/push`, and the
 * hub encrypts it for each of that person's paired phones (see push.ts).
 */
import { BAD_ADDRESS, requestAddress } from '../request-address.ts';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer as createHttps, type Server } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isAbsolute, relative, resolve as resolvePath } from 'node:path';
import { employees, type Resolved } from '../company/people.ts';
import { tree } from '../company/scopes.ts';
import { RUN_GROUPS } from '../runs/api.ts';
import { appendAudit, auditFile, readAudit, verifyAudit } from './audit.ts';
import { checkDevice, claimPairCode, createPairCode, DEVICE_MAX_MS, devicesFile, endDevice, listDevices, PAIR_CODE_MS, postsKey, revokeDevice } from './devices.ts';
import { BotKeys } from './chat.ts';
import { HOOKS, whatsappCheck } from './hooks.ts';
import { closePicture, hostPicture, MEDIA_BYTES, pictureAt } from './media.ts';
import { answersFor, openAsk, reachable, settleAnswer } from './posts.ts';
import { dropReplies, noteSent, repliesFor } from './replies.ts';
import { decisionsOf, recordDecision, settleDecision, type Decision } from './decisions.ts';
import { changesOf, recordChange, roleOwned, settleChange, type Change } from './changes.ts';
import { inboxesOf, sanitizeInbox, storeInbox } from './inbox.ts';
import { checkSubscription, dropEndpoint, pushFile, pushKeys, pushPayload, sendPush, subscribe, subscriptionsOf, unsubscribe } from './push.ts';
import { writeReport, type HubReport } from './report.ts';
import { dropTalk, keyOf, MOST_BODY, sanitizeTalk, storeTalk } from '../host/conversations.ts';
import { brandPage, GITHUB_MARK, type BrandPage } from '../brand-page.ts';
import { sessionRule } from './session-rule.ts';
import { COOKIE_NAME, RateLimit, checkSession, createSession, endSession, sameOrigin, sessionCookie, sessionsFile } from './sessions.ts';
import { employeeFor, hubSettings, httpFetch, pollToken, startDeviceFlow, type Http } from './signin.ts';
import { place, reachOf, sanitize, viewFor, type View } from './view.ts';

export const FLOW_COOKIE = '__Host-onecrew-hub-flow';
/** A paired phone's cookie: opens the phone's own pages only, never the company view or the audit trail. */
export const PHONE_COOKIE = '__Host-onecrew-phone';
const MAX_BODY = 256 * 1024;
/** What a computer's key for company posts and messages opens. */
const POSTS_API = new Set(['/api/messages', '/api/messages/done', '/api/posts', '/api/posts/settle', '/api/media', '/api/media/close']);
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);
/** Who reads the audit trail: owners, system administrators and auditors. */
export const readsAudit = (authority: string): boolean => authority === 'company_owner' || authority === 'system_administrator' || authority === 'auditor';

export interface HubContext {
  /** The company's own workspace: the employee registry, the scope tree and the hub settings. */
  root: string;
  /** Where workspace reports are kept. */
  folder: string;
  /** The hub's data home: sessions and the audit trail. */
  home: string;
  /** The address people reach the hub at, such as https://hub.example.com. */
  origin: string;
  http?: Http;
  now?: () => number;
  /** Who is asking, when a proxy the administrator named stands in front; the connection's own address unless given. */
  clientAddress?: (req: IncomingMessage) => string;
  /** Where the chat services' secrets are read; the hub process's own environment unless given. */
  env?: NodeJS.ProcessEnv;
  /** Someone linked themselves in a chat app, so the company's records changed. */
  linked?: (who: string, via: string) => void;
  /** One press instead of a code to type, where the company has an app on GitHub that can do it; undefined when not. */
  oneClick?: () => OneClick | undefined;
}
export interface OneClick { at: (state: string, challenge: string) => string; token: (code: string, verifier: string) => Promise<string> }
/** A sign-in that went to GitHub's own page. The state starts with this, so its way back is told from other connections. */
export const SIGN_IN_STATE = 'in.';

export interface ListenerOptions { root: string; host: string; port: number; cert: string; key: string; origin: string }

const inside = (dir: string, file: string): boolean => { const r = relative(resolvePath(dir), resolvePath(file)); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };

/** Everything that must be fixed before the hub listens; empty means it may start. A company server that is still to be set up starts with nobody in it (`fresh`). */
export function listenerProblems(o: ListenerOptions, fresh = false): string[] {
  const out: string[] = [];
  let url: URL | undefined;
  try { url = new URL(o.origin); } catch { out.push(`--origin ${o.origin} is not an address`); }
  if (url && url.protocol !== 'https:') out.push('--origin must be an https address: the hub never serves plain HTTP');
  if (url && (url.pathname !== '/' || url.search || url.hash || url.username || url.password)) out.push('--origin is the address alone, with no path, query or user');
  if (!Number.isInteger(o.port) || o.port < 0 || o.port > 65535) out.push(`--port ${o.port} is not a port`);
  for (const [name, file] of [['--cert', o.cert], ['--key', o.key]] as const) {
    if (!file) { out.push(`${name} is needed: the hub serves TLS only`); continue; }
    if (!existsSync(file)) { out.push(`${name} ${file} does not exist`); continue; }
    if (inside(o.root, file)) out.push(`${name} ${file} is inside the company's repository; keep certificates and keys outside it`);
  }
  if (o.key && existsSync(o.key) && process.platform !== 'win32' && (statSync(o.key).mode & 0o077) !== 0) out.push(`--key ${o.key} can be read by others; make it readable by the hub's account alone (chmod 600)`);
  if (fresh) return out;
  if (!employees(o.root).some((e) => e.status === 'active' && e.authority === 'company_owner')) out.push('no active company owner is in the employee registry (onecrew company people add ... --authority company_owner)');
  if (!hubSettings(o.root).githubClientId) out.push('no GitHub sign-in app is set (onecrew hub client-id <id> --as <your id>)');
  return out;
}

export const isLoopback = (host: string): boolean => LOOPBACK.has(host);

interface Flow { deviceCode: string; userCode: string; verificationUri: string; interval: number; nextAt: number; expiresAt: number; from: string; back: string }

const HEADERS: Record<string, string> = {
  'strict-transport-security': 'max-age=31536000',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; manifest-src 'self'; form-action 'self' https://github.com; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
  'cache-control': 'no-store',
};

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/**
 * What a phone needs to keep the hub on its home screen: a manifest that opens the Inbox in its own window, and
 * the brand icon at the sizes phones ask for. Nothing in them is private, so they are served without a sign-in.
 */
export const MANIFEST = { name: 'OneCrew Inbox', short_name: 'OneCrew', start_url: '/inbox', scope: '/', display: 'standalone', background_color: '#ffffff', theme_color: '#0f6b80', icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }] } as const;
/**
 * The two scripts the hub serves, both for phone notifications, and the one page that loads them. Every other
 * page runs no script at all; the Alerts page may load these from the hub itself and call back to the hub only.
 */
export const PUSH_CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; worker-src 'self'; style-src 'unsafe-inline'; img-src 'self'; manifest-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
export const SW_JS = `self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = {}; }
  const title = typeof d.title === 'string' && d.title ? d.title : 'OneCrew OS';
  e.waitUntil(self.registration.showNotification(title, { body: typeof d.source === 'string' && d.source ? 'From ' + d.source : '', icon: '/icon-192.png' }));
});
self.addEventListener('notificationclick', (e) => { e.notification.close(); e.waitUntil(self.clients.openWindow('/inbox')); });
`;
export const PUSH_JS = `(() => {
  const on = document.getElementById('push-on');
  const off = document.getElementById('push-off');
  const say = (t) => { document.getElementById('push-state').textContent = t; };
  const key = document.getElementById('push-key').dataset.key;
  const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)), (c) => c.charCodeAt(0));
  const post = (path, body) => fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    say('This browser cannot take notifications from the hub. On an iPhone, add the hub to your home screen and open it from there.');
    on.hidden = true; off.hidden = true; return;
  }
  on.addEventListener('click', async () => {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js');
      if (await Notification.requestPermission() !== 'granted') { say('Notifications are not allowed for the hub on this phone. Allow them in the phone settings and try again.'); return; }
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
      const r = await post('/inbox/push', sub.toJSON());
      say(r.ok ? 'On. This phone is told when something new reaches your Inbox.' : 'The hub did not keep this phone: ' + ((await r.json().catch(() => ({}))).error || r.status));
    } catch (e) { say('Not switched on: ' + e.message); }
  });
  off.addEventListener('click', async () => {
    try {
      const reg = await navigator.serviceWorker.getRegistration('/');
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) await sub.unsubscribe();
      const r = await post('/inbox/push/off', {});
      say(r.ok ? 'Off. This phone is no longer told.' : 'The hub did not answer; try again.');
    } catch (e) { say('Not switched off: ' + e.message); }
  });
})();
`;
const ICONS: Record<string, string> = { '/icon-180.png': 'brand-icon.png', '/icon-192.png': 'brand-icon-192.png', '/icon-512.png': 'brand-icon-512.png' };
const HEAD = `<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icon-180.png"><meta name="theme-color" content="${MANIFEST.theme_color}"><meta name="apple-mobile-web-app-title" content="${MANIFEST.short_name}">`;
export const page = (title: string, body: string, layout: BrandPage['layout'] = 'narrow', nav = '', home = '/'): string => brandPage({ title, body, layout, nav, home, head: HEAD, icon: '/icon-180.png' });
/** Where a person goes on after signing in: a page of the web app here, never another address. */
const backTo = (v: string | null | undefined): string => (v && v.length <= 300 && /^\/app(\/[\w-]+)*\/?(\?[\w=&.%-]*)?$/.test(v) ? v : '/');
const hiddenBack = (back: string): string => (back === '/' ? '' : `<input type="hidden" name="back" value="${esc(back)}">`);
const FRIENDLY = 'Sign in with your GitHub account';
/** Copies the code, and goes on by itself once GitHub has said yes. Without it the Continue button does the same. */
export const SIGNIN_JS = `(() => {
  const copy = document.getElementById('copy'), code = document.getElementById('code'), state = document.getElementById('state');
  if (copy && navigator.clipboard) { copy.hidden = false; copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(code.textContent); copy.textContent = 'Copied'; } catch { copy.textContent = 'Select it'; } }); }
  let timer, busy = false;
  const ask = async () => {
    if (busy) return;
    busy = true; clearTimeout(timer);
    let wait = 5;
    try {
      const r = await fetch('/signin/poll', { method: 'POST', headers: { accept: 'application/json' } }), b = await r.json();
      if (b.to) { location.replace(b.to); return; }
      if (b.problem) { state.textContent = b.problem; return; }
      wait = b.waiting || 5;
    } catch { wait = 10; } finally { busy = false; }
    timer = setTimeout(ask, wait * 1000);
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void ask(); });
  timer = setTimeout(ask, 5000);
})();
`;
const SIGNIN_CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; img-src 'self'; manifest-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const cookies = (req: IncomingMessage): Record<string, string> => Object.fromEntries((req.headers.cookie ?? '').split(';').map((c) => c.trim().split('=')).filter((p) => p.length === 2 && p[0]).map(([k, v]) => [k!, v!]));
const clear = (name: string): string => `${name}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`;
const groups = (g: Record<string, number>): string => RUN_GROUPS.filter((k) => g[k]).map((k) => `${k} ${g[k]}`).join(', ') || 'no runs';

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((ok, fail) => {
    let size = 0;
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => { size += c.length; if (size > limit) { fail(new Error('too large')); req.destroy(); } else parts.push(c); });
    req.on('end', () => ok(Buffer.concat(parts).toString('utf8')));
    req.on('error', fail);
  });
}

/** The hub's request handler. Kept apart from the listener so tests can drive it without a certificate. */
export function createHubHandler(ctx: HubContext): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const http = ctx.http ?? httpFetch;
  const now = ctx.now ?? Date.now;
  const host = new URL(ctx.origin).host;
  const flows = new Map<string, Flow>();
  const trips = new Map<string, { state: string; verifier: string; expiresAt: number; back: string }>();
  const signinLimit = new RateLimit(5, 60_000);
  const pollLimit = new RateLimit(30, 60_000);
  const requestLimit = new RateLimit(120, 60_000);
  const hookLimit = new RateLimit(300, 60_000);
  const botKeys = new BotKeys(http);
  // Pairing codes are about 40 bits; claims are limited per address, and wrong ones across all addresses together.
  const claimLimit = new RateLimit(5, 60_000);
  const wrongClaims: number[] = [];
  const WRONG_MAX = 30; const WRONG_WINDOW_MS = 10 * 60_000;
  const devices = devicesFile(ctx.home);
  const sessions = sessionsFile(ctx.home);
  const audit = auditFile(ctx.home);
  const pushes = pushFile(ctx.home);

  const send = (res: ServerResponse, status: number, body: string, type = 'text/html; charset=utf-8', extra: Record<string, string | string[]> = {}): void => {
    res.writeHead(status, { ...HEADERS, 'content-type': type, ...extra });
    res.end(body);
  };
  const json = (res: ServerResponse, status: number, value: unknown): void => send(res, status, JSON.stringify(value), 'application/json');
  const redirect = (res: ServerResponse, to: string, extra: Record<string, string | string[]> = {}): void => send(res, 303, '', 'text/plain', { location: to, ...extra });

  async function startFlow(from: string, back = '/'): Promise<{ id: string; flow: Flow }> {
    const clientId = hubSettings(ctx.root).githubClientId;
    if (!clientId) throw new Error('this hub has no GitHub sign-in app yet');
    const code = await startDeviceFlow(clientId, http);
    for (const [k, f] of flows) if (f.expiresAt <= now()) flows.delete(k);
    const id = randomBytes(32).toString('base64url');
    const flow: Flow = { deviceCode: code.deviceCode, userCode: code.userCode, verificationUri: code.verificationUri, interval: code.interval, nextAt: now() + code.interval * 1000, expiresAt: now() + code.expiresIn * 1000, from, back };
    flows.set(id, flow);
    return { id, flow };
  }

  /** One check of a sign-in in progress: the new session id, still waiting, or a refusal (which ends the flow). */
  async function pollFlow(id: string | undefined): Promise<{ session: string; who: Resolved } | { waiting: number }> {
    const flow = id ? flows.get(id) : undefined;
    if (!flow || flow.expiresAt <= now()) { if (id) flows.delete(id); throw new Error('no sign-in is in progress, or it expired; start again'); }
    if (now() < flow.nextAt) return { waiting: Math.ceil((flow.nextAt - now()) / 1000) };
    const clientId = hubSettings(ctx.root).githubClientId!;
    try {
      const p = await pollToken(clientId, flow.deviceCode, flow.interval, http);
      if (!('token' in p)) { flow.interval = p.interval; flow.nextAt = now() + p.interval * 1000; return { waiting: p.interval }; }
      flows.delete(id!);
      return await admit(p.token, flow.from);
    } catch (e) {
      flows.delete(id!);
      refusedSignIn(flow.from, e);
      throw e;
    }
  }

  /** Starts the session of whoever GitHub says this is, when they work here. The token is used for that and not kept. */
  async function admit(token: string, from: string): Promise<{ session: string; who: Resolved }> {
    const who = await employeeFor(ctx.root, token, http);
    const session = createSession(sessions, who, now(), from);
    appendAudit(audit, { who: who.employee.id, what: 'sign-in', scope: 'company', outcome: 'ok', from, detail: `GitHub ${who.login}` });
    return { session, who };
  }
  const refusedSignIn = (from: string, e: unknown): void => { appendAudit(audit, { who: 'unknown', what: 'sign-in', scope: 'company', outcome: 'refused', from, detail: (e as Error).message }); };
  /** The cookies of a new sign-in. The one it replaces in this browser ends, so none is left behind. */
  const signedInCookies = (session: string, before: string | undefined): Record<string, string[]> => {
    if (before) endSession(sessions, before);
    return { 'set-cookie': [sessionCookie(session, sessionRule(ctx.root).max), clear(FLOW_COOKIE)] };
  };
  const STAYS = { day: 'You stay signed in here while you use it at least once a day.', week: 'You stay signed in here while you use it at least once a week.', month: 'You stay signed in here for 30 days.' };
  const signInHtml = (back = '/', problem = ''): string => page('Sign in', `<h1>Sign in</h1><p class="muted">to ${esc(host)}</p>${problem ? `<p class="bad" role="alert">${esc(problem)}</p>` : ''}<form method="post" action="/signin">${hiddenBack(back)}<button>${GITHUB_MARK}Sign in with GitHub</button></form>${ctx.oneClick?.() ? `<form method="post" action="/signin">${hiddenBack(back)}<input type="hidden" name="with" value="code"><button class="link">Use a code instead</button></form>` : ''}<p class="muted" style="margin-top:22px">${FRIENDLY}, the one your company added for you. ${STAYS[sessionRule(ctx.root).stay]}</p>`, 'split');

  const viewHtml = (v: View, who: Resolved): string => {
    const rows = v.records.map((p) => {
      const r = p.report;
      return `<tr><td>${esc(p.scope)}</td><td>${esc(r.workspace)}</td><td>${esc(r.reporter)}</td><td>${esc(r.repo ?? '')}</td><td>${r.projects.length}</td><td>${esc(groups(r.runs.groups))}</td><td>${r.check ? (r.check.ok ? 'passed' : `failed ${r.check.failed}`) : ''}</td><td>${p.stale ? `stale since ${esc(r.at.slice(0, 10))}` : esc(r.at.slice(0, 16).replace('T', ' '))}</td></tr>`;
    }).join('');
    const audits = readsAudit(who.authority);
    return page('Company hub', `<h1>Company hub</h1><p>Signed in as ${esc(who.employee.id)}. You see ${v.reach === 'all' ? 'every scope' : v.reach.length ? esc(v.reach.join(', ')) : 'no scope yet'}. <form method="post" action="/signout"><button>Sign out</button></form>${audits ? ' <a href="/audit">Audit trail</a>' : ''}</p>`
      + (v.records.length ? `<table><tr><th>Scope</th><th>Workspace</th><th>Reporter</th><th>Repository</th><th>Projects</th><th>Runs</th><th>Last check</th><th>Reported</th></tr>${rows}</table>` : '<p>No workspace report in your scopes yet.</p>')
      + (v.others.workspaces ? `<p>Elsewhere in the company: ${v.others.workspaces} workspace(s), ${esc(groups(v.others.runs))}.</p>` : '')
      + v.refused.map((f) => `<p>Not read: ${esc(f.file)}: ${esc(f.why)}.</p>`).join(''), 'wide');
  };

  const flowHtml = (f: Flow, note = ''): string => page('Sign in', `<h1>Approve it on GitHub</h1><ol class="steps"><li><div>Copy this code.</div></li></ol><div class="code"><code id="code">${esc(f.userCode)}</code><button id="copy" type="button" class="secondary" hidden>Copy</button></div><ol class="steps" style="counter-reset:s 1"><li><div>Open GitHub, paste the code and approve.<br><a class="button" style="margin-top:10px" href="${esc(f.verificationUri)}" target="_blank" rel="noopener noreferrer">${GITHUB_MARK}Open GitHub</a></div></li><li><div>Come back here.</div></li></ol><p id="state" class="${note ? 'note' : 'muted'}" role="status">${note ? esc(note) : 'This page goes on by itself after you approve.'}</p><form method="post" action="/signin/poll"><button class="secondary">Continue</button></form><script src="/signin.js"></script>`, 'split');

  /** Takes a report from a signed-in person: re-read as the hub reads any report, filed under them, refused outside their scopes. */
  function receiveReport(raw: unknown, who: Resolved, from: string): { status: number; body: Record<string, unknown> } {
    let r: HubReport;
    try { r = sanitize(raw); } catch (e) {
      appendAudit(audit, { who: who.employee.id, what: 'hub report', scope: 'none', outcome: 'refused', from, detail: (e as Error).message });
      return { status: 400, body: { error: `not read: ${(e as Error).message}` } };
    }
    const t = tree(ctx.root);
    const c = place(t, r);
    const reach = reachOf(t, who);
    if (reach !== 'all' && !c.some((s) => reach.has(s))) {
      appendAudit(audit, { who: who.employee.id, what: 'hub report', scope: c[0]!, outcome: 'refused', from, detail: `${r.repo ?? 'no repository'} is outside their scopes` });
      return { status: 403, body: { error: `refused: ${r.repo ?? 'a report with no repository'} belongs to ${c[0]}, which is outside your scopes` } };
    }
    const reporter = `${who.employee.id}-${r.reporter}`.replace(/[^\w.-]+/g, '-').slice(0, 63);
    const filed: HubReport = { ...r, reporter };
    writeReport(ctx.folder, sanitize(filed));
    appendAudit(audit, { who: who.employee.id, what: 'hub report', scope: c[0]!, outcome: 'ok', from, detail: `${r.workspace}: ${r.runs.total} run(s)` });
    return { status: 200, body: { filed: reporter, scope: c[0] } };
  }

  /** One pairing claim, from the API or the pairing page. */
  function claim(code: unknown, name: unknown, from: string): ReturnType<typeof claimPairCode> | { status: number; error: string } {
    // Once too many wrong codes have come in, from anywhere, every claim waits, so codes cannot be guessed at scale.
    while (wrongClaims.length && now() - wrongClaims[0]! >= WRONG_WINDOW_MS) wrongClaims.shift();
    if (wrongClaims.length >= WRONG_MAX) return { status: 429, error: 'pairing is paused after too many wrong codes; try again in a few minutes' };
    try {
      const r = claimPairCode(devices, ctx.root, String(code ?? ''), name, now(), from);
      appendAudit(audit, { who: r.person.employee.id, what: 'phone paired', scope: 'self', outcome: 'ok', from, detail: `${r.device.id} ${r.device.name}` });
      return r;
    } catch (e) {
      wrongClaims.push(now());
      appendAudit(audit, { who: 'unknown', what: 'phone paired', scope: 'self', outcome: 'refused', from, detail: (e as Error).message.slice(0, 120) });
      return { status: 403, error: (e as Error).message };
    }
  }

  /** One answer from a phone or browser, kept as pending for the person's computer; audited either way. */
  function decide(employee: string, body: Record<string, unknown>, device: string, from: string): { status: number; body: Record<string, unknown>; decision?: Decision } {
    try {
      const d = recordDecision(ctx.home, employee, { ...body, version: typeof body.version === 'string' ? Number(body.version) : body.version }, device, now());
      appendAudit(audit, { who: employee, what: 'decision recorded', scope: 'self', outcome: 'ok', from, detail: `${d.id}: ${d.action} ${d.workspace} ${d.item} from ${device}` });
      return { status: 200, body: { decision: d.id, state: d.state }, decision: d };
    } catch (e) {
      appendAudit(audit, { who: employee, what: 'decision recorded', scope: 'self', outcome: 'refused', from, detail: `${String(body.item ?? '').slice(0, 40)}: ${(e as Error).message.slice(0, 100)}` });
      return { status: 409, body: { error: (e as Error).message } };
    }
  }
  /** One role or automation change from a phone or browser, kept as pending for the person's computer; audited either way. */
  function change(employee: string, body: Record<string, unknown>, device: string, from: string): { status: number; body: Record<string, unknown> } {
    try {
      const c = recordChange(ctx.home, employee, body, device, now());
      appendAudit(audit, { who: employee, what: 'change recorded', scope: 'self', outcome: 'ok', from, detail: `${c.id}: ${c.action} ${c.workspace} ${c.target}${c.at ? ` ${c.at}` : ''} from ${device}` });
      return { status: 200, body: { change: c.id, state: c.state } };
    } catch (e) {
      appendAudit(audit, { who: employee, what: 'change recorded', scope: 'self', outcome: 'refused', from, detail: `${String(body.target ?? '').slice(0, 40)}: ${(e as Error).message.slice(0, 100)}` });
      return { status: 409, body: { error: (e as Error).message } };
    }
  }
  const STATE_WORDS: Record<Decision['state'], string> = { pending: 'waiting for your computer', applied: 'done by your computer', stale: 'changed before your computer got to it', refused: 'refused by your computer', failed: 'failed on your computer' };

  const pairHtml = (note = ''): string => page('Pair this phone', `<h1>Pair this phone</h1><p>On your computer, run <code>onecrew hub pair --hub ${esc(ctx.origin)}</code> and type the code it shows.</p>${note ? `<p>${esc(note)}</p>` : ''}<form method="post" action="/pair"><p><label>Code <input name="code" autocomplete="one-time-code" autocapitalize="characters" maxlength="9" required></label></p><p><label>Name for this phone <input name="name" maxlength="40" placeholder="phone"></label></p><button>Pair</button></form>`);
  const when = (t: number): string => (t ? new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'unknown');
  const PHONE_PAGES = [['Inbox', '/inbox'], ['Reports', '/inbox/briefings'], ['Roles', '/inbox/roles'], ['Projects', '/inbox/projects'], ['Work', '/inbox/work'], ['Connections', '/inbox/connections'], ['Runs', '/inbox/runs'], ['Alerts', '/inbox/alerts']] as const;
  /** The start of one of the phone pages, up to and with each workspace's own part; the caller closes it. */
  const phoneHead = (title: typeof PHONE_PAGES[number][0], who: string, note: string): string =>
    page(title === 'Inbox' ? 'Your Inbox' : title, '', 'wide', PHONE_PAGES.map(([t, href]) => (t === title ? `<strong>${t}</strong>` : `<a href="${href}">${t}</a>`)).join(' '), '/inbox').replace(/<\/main><footer>.*$/s, '')
    + `<h1>${title === 'Inbox' ? 'Your Inbox' : title}</h1><p>${esc(who)}. <form method="post" action="/inbox/signout"><button>Unpair this phone</button></form></p>${note ? `<p>${esc(note)}</p>` : ''}`;
  const phonePage = (title: typeof PHONE_PAGES[number][0], who: string, note: string, all: ReturnType<typeof inboxesOf>, each: (w: ReturnType<typeof inboxesOf>[number]) => string): string =>
    phoneHead(title, who, note)
    + (all.length ? all.map((w) => `<h2>${esc(w.workspace)}</h2><p><small>Sent ${esc(w.at.slice(0, 16).replace('T', ' '))} UTC.</small></p>${each(w)}`).join('')
      : '<p>No workspace has sent your Inbox yet. On a computer, <code>onecrew hub report --to</code> the hub sends it.</p>');
  const CHANGE_WORDS: Record<Change['action'], string> = { 'role-on': 'switch on', 'role-off': 'switch off', 'job-pause': 'pause', 'job-resume': 'resume', 'job-time': 'move to' };
  /** A workspace's roles and scheduled jobs, each with the changes the phone may ask of it. */
  const controlsHtml = (w: ReturnType<typeof inboxesOf>[number], changes: Change[]): string => {
    const waiting = new Set(changes.filter((c) => c.state === 'pending' && c.workspace === w.workspace).map((c) => `${c.action.slice(0, 4)}/${c.target}`));
    const form = (action: string, target: string, label: string, extra = ''): string => `<form method="post" action="/inbox/change"><input type="hidden" name="workspace" value="${esc(w.workspace)}"><input type="hidden" name="action" value="${action}"><input type="hidden" name="target" value="${esc(target)}">${extra}<button>${label}</button></form>`;
    const roleAct = (r: typeof w.roles[number]): string => waiting.has(`role/${r.name}`) ? '<small>Changed; waiting for your computer.</small>'
      : r.state === 'on' ? form('role-off', r.name, 'Switch off')
      : r.state === 'off' ? `<a href="/inbox/role?workspace=${encodeURIComponent(w.workspace)}&amp;role=${encodeURIComponent(r.name)}">Switch on…</a>`
      : '<small>Needs a connection; connect it on your computer.</small>';
    const jobAct = (j: typeof w.jobs[number]): string => roleOwned(j.kind) ? '<small>Set by its role.</small>'
      : waiting.has(`job-/${j.id}`) ? '<small>Changed; waiting for your computer.</small>'
      : `${form(j.paused ? 'job-resume' : 'job-pause', j.id, j.paused ? 'Resume' : 'Pause')} ${form('job-time', j.id, 'Move', `<input name="at" maxlength="40" required placeholder="daily 09:00"> `)}`;
    return (w.roles.length ? `<h3>Roles</h3><table><tr><th>Role</th><th>Runs</th><th>State</th><th></th></tr>${w.roles.map((r) => `<tr><td>${esc(r.title || r.name)}</td><td>${esc(r.cadence)}</td><td>${esc(r.state)}</td><td>${roleAct(r)}</td></tr>`).join('')}</table>` : '')
      + (w.jobs.length ? `<h3>Automations</h3><table><tr><th>Job</th><th>Kind</th><th>Runs</th><th></th></tr>${w.jobs.map((j) => `<tr><td>${esc(j.id)}</td><td>${esc(j.kind)}</td><td>${esc(j.at)}${j.paused ? ' (paused)' : ''}</td><td>${jobAct(j)}</td></tr>`).join('')}</table>` : '');
  };
  const inboxHtml = (who: string, all: ReturnType<typeof inboxesOf>, decisions: Decision[], note = ''): string => {
    const pending = new Set(decisions.filter((d) => d.state === 'pending').map((d) => `${d.workspace}/${d.item}`));
    const hidden = (w: string, i: { id: string; version: number }): string => `<input type="hidden" name="workspace" value="${esc(w)}"><input type="hidden" name="item" value="${esc(i.id)}"><input type="hidden" name="version" value="${esc(i.version)}">`;
    const actions = (w: string, i: ReturnType<typeof inboxesOf>[number]['items'][number]): string => {
      if (pending.has(`${w}/${i.id}`)) return '<br><small>Answered; waiting for your computer.</small>';
      if (i.status !== 'open' && i.status !== 'failed') return '';
      const reason = (action: string, label: string, hint: string) => `<form method="post" action="/inbox/decide">${hidden(w, i)}<input type="hidden" name="action" value="${action}"><input name="reason" maxlength="200" required placeholder="${esc(hint)}"> <button>${label}</button></form>`;
      return `<br>${i.kind === 'review' ? `<a href="/inbox/confirm?workspace=${encodeURIComponent(w)}&amp;item=${encodeURIComponent(i.id)}">Approve…</a> ` : `<form method="post" action="/inbox/decide">${hidden(w, i)}<input type="hidden" name="action" value="done"><button>Mark read</button></form> `}`
        + (i.kind === 'review' ? `${reason('reject', 'Reject', 'why')} ${reason('return', 'Send back', 'what is wrong or missing')}` : '');
    };
    return phonePage('Inbox', who, note, all, (w) => w.items.length ? `<table><tr><th>Item</th><th>Role</th><th>Severity</th><th>State</th></tr>${w.items.map((i) => `<tr><td>${esc(i.title)}${i.wouldWrite ? `<br><small>${esc(i.wouldWrite)}</small>` : ''}${actions(w.workspace, i)}</td><td>${esc(i.role)}</td><td>${esc(i.severity)}</td><td>${esc(i.status)}</td></tr>`).join('')}</table>` : '<p>Nothing waits here.</p>')
      + (decisions.length ? `<h2>Your answers</h2><table><tr><th>Item</th><th>Answer</th><th>Where it stands</th></tr>${decisions.slice(0, 20).map((d) => `<tr><td>${esc(d.title)}</td><td>${esc(d.action)}${d.reason ? `: ${esc(d.reason)}` : ''}</td><td>${esc(STATE_WORDS[d.state])}${d.detail ? `: ${esc(d.detail)}` : ''}</td></tr>`).join('')}</table>` : '') + '</main></body></html>';
  };
  const rolesHtml = (who: string, all: ReturnType<typeof inboxesOf>, changes: Change[], note = ''): string =>
    phonePage('Roles', who, note, all, (w) => controlsHtml(w, changes) || '<p>No roles or scheduled jobs here.</p>')
    + (changes.length ? `<h2>Your changes</h2><table><tr><th>What</th><th>Change</th><th>Where it stands</th></tr>${changes.slice(0, 20).map((c) => `<tr><td>${esc(c.workspace)}: ${esc(c.target)}</td><td>${esc(CHANGE_WORDS[c.action])}${c.at ? ` ${esc(c.at)}` : ''}</td><td>${esc(STATE_WORDS[c.state])}${c.detail ? `: ${esc(c.detail)}` : ''}</td></tr>`).join('')}</table>` : '') + '</main></body></html>';
  const briefingsHtml = (who: string, all: ReturnType<typeof inboxesOf>): string =>
    phonePage('Reports', who, '', all, (w) => w.briefings.length ? w.briefings.map((b) => `<h3>${esc(b.title)}${b.read ? '' : ' <small>(new)</small>'}</h3><p><small>${esc(b.role)}, ${esc(when(b.at))}</small></p>${b.lines.length ? `<ul>${b.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}`).join('') : '<p>No briefings yet.</p>') + '<p><small>The first lines of each briefing; the rest is on your computer.</small></p></main></body></html>';
  const connectionsHtml = (who: string, all: ReturnType<typeof inboxesOf>): string =>
    phonePage('Connections', who, '', all, (w) => w.connections.length ? `<table><tr><th>Connection</th><th>Kind</th><th>State</th><th>Used by</th></tr>${w.connections.map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.kind)}</td><td>${c.connected ? 'connected' : 'not connected'}</td><td>${esc(c.usedBy.join(', ') || 'no role')}</td></tr>`).join('')}</table>` : '<p>No connections listed.</p>') + '<p><small>Connect or disconnect on your computer: <code>onecrew role connect &lt;name&gt;</code>. A connection can need a secret, and none goes through the phone.</small></p></main></body></html>';
  const runsHtml = (who: string, all: ReturnType<typeof inboxesOf>): string =>
    phonePage('Runs', who, '', all, (w) => w.runs.length ? `<table><tr><th>When</th><th>Role</th><th>Started by</th><th>Outcome</th><th>Findings</th><th>Cost</th></tr>${w.runs.map((x) => `<tr><td>${esc(when(x.at))}</td><td>${esc(x.role)}</td><td>${esc(x.trigger)}</td><td>${esc(x.outcome)}</td><td>${x.findings}</td><td>$${x.spent.toFixed(2)}</td></tr>`).join('')}</table>` : '<p>No role runs yet.</p>') + '<p><small>A run\'s output and why it failed are on your computer: <code>onecrew role runs</code>.</small></p></main></body></html>';
  const PROJECT_WORDS: Record<string, string> = { running: 'running', idle: 'not started', stopped: 'stopped', exited: 'ended', lost: 'stopped unexpectedly' };
  const projectsHtml = (who: string, all: ReturnType<typeof inboxesOf>): string =>
    phonePage('Projects', who, '', all, (w) => w.projects.length ? `<table><tr><th>Project</th><th>State</th><th>Since</th></tr>${w.projects.map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(PROJECT_WORDS[p.state] ?? p.state)}${p.exitCode !== undefined && p.exitCode !== 0 ? ` with code ${p.exitCode}` : ''}</td><td>${p.since ? esc(when(p.since)) : ''}</td></tr>`).join('')}</table>` : '<p>No projects listed.</p>') + '<p><small>As your computer last saw them. Start, stop and what a project printed are on your computer: <code>onecrew start</code>, <code>onecrew stop</code>.</small></p></main></body></html>';
  const workHtml = (who: string, all: ReturnType<typeof inboxesOf>): string =>
    phonePage('Work', who, '', all, (w) => w.work.length ? `<table><tr><th>Item</th><th>State</th><th>Priority</th><th>Held by</th></tr>${w.work.map((i) => `<tr><td>${esc(i.id)}: ${esc(i.title)}${i.due ? `<br><small>due ${esc(i.due)}</small>` : ''}${i.waitsOn.length ? `<br><small>waits on ${esc(i.waitsOn.join(', '))}</small>` : ''}${i.blocked ? `<br><small>blocked: ${esc(i.blocked)}</small>` : ''}</td><td>${esc(i.status)}</td><td>${i.priority}</td><td>${esc(i.heldBy ?? 'nobody')}</td></tr>`).join('')}</table>` : '<p>Nothing open in the work map.</p>') + '<p><small>The open items in order. Claim, note and mark done on your computer: <code>onecrew work</code>.</small></p></main></body></html>';
  const alertsHtml = (who: string, on: boolean): string =>
    phoneHead('Alerts', who, '')
    + `<p>This phone can be told when something new reaches your Inbox. A notification shows the item's title and the role or job that sent it, and nothing else. It travels through your phone maker's push service (Google, Apple, Mozilla or Microsoft), encrypted so that only this phone can read it.</p>`
    + `<p id="push-state">${on ? 'On. This phone is told when something new reaches your Inbox.' : 'Off on this phone.'}</p><p><button id="push-on" type="button">Switch on</button> <button id="push-off" type="button">Switch off</button></p><p id="push-key" hidden data-key="${esc(pushKeys(ctx.home).publicKey)}"></p>`
    + `<p><small>On an iPhone, add the hub to your home screen first and open it from there. Your computer decides what is sent: <code>onecrew deliver target add phone --kind push --hub ${esc(host)}</code> and a rule for it.</small></p><script src="/push.js"></script></main></body></html>`;
  const roleOnHtml = (w: string, r: ReturnType<typeof inboxesOf>[number]['roles'][number]): string => page('Switch this role on', `<h1>Switch ${esc(r.title || r.name)} on?</h1><p>It runs ${esc(r.cadence)}, and each run can spend from its budget.</p><p>Your computer switches it on when it next reports, and only if the role is still off by then.</p><form method="post" action="/inbox/change"><input type="hidden" name="workspace" value="${esc(w)}"><input type="hidden" name="action" value="role-on"><input type="hidden" name="target" value="${esc(r.name)}"><button>Switch on</button></form> <a href="/inbox/roles">Back</a>`);
  const confirmHtml = (w: string, i: ReturnType<typeof inboxesOf>[number]['items'][number]): string => page('Approve this item', `<h1>Approve this item?</h1><p>${esc(i.title)}</p><p>${esc(i.wouldWrite ?? 'Approving sends what the role proposed.')}</p><p>Your computer does this when it next reports, and only if the item has not changed by then.</p><form method="post" action="/inbox/decide"><input type="hidden" name="workspace" value="${esc(w)}"><input type="hidden" name="item" value="${esc(i.id)}"><input type="hidden" name="version" value="${esc(i.version)}"><input type="hidden" name="action" value="approve"><button>Approve</button></form> <a href="/inbox">Back</a>`);

  return async (req, res) => {
    const from = (ctx.clientAddress?.(req) ?? req.socket.remoteAddress ?? 'unknown').slice(0, 80);
    try {
      if (req.headers.host !== host) { send(res, 421, 'This hub answers only at its own address.', 'text/plain'); return; }
      const url = requestAddress(req, ctx.origin);
      if (!url) { send(res, 400, BAD_ADDRESS, 'text/plain'); return; }
      const path = url.pathname;
      const method = req.method ?? 'GET';

      // A picture of an approved post, for the platform it goes to: whoever has the address, for at most an hour.
      if (path.startsWith('/m/')) {
        const p = method === 'GET' && hookLimit.allow(from, now()) ? pictureAt(ctx.home, path, now()) : undefined;
        if (!p) { send(res, 404, 'Nothing here.', 'text/plain'); return; }
        res.writeHead(200, { ...HEADERS, 'content-type': p.type, 'content-length': p.bytes.length });
        res.end(p.bytes);
        return;
      }

      // Chat services call here without a sign-in; each request proves which service sent it.
      const hook = method === 'POST' && path.startsWith('/hooks/') ? HOOKS[path.slice('/hooks/'.length) as keyof typeof HOOKS] : undefined;
      if (path.startsWith('/hooks/')) {
        const checked = method === 'GET' && path === '/hooks/whatsapp' ? whatsappCheck(ctx.env ?? process.env, url.searchParams) : undefined;
        if (checked !== undefined) { send(res, 200, checked, 'text/plain'); return; }
        if (!hook) { json(res, 404, { error: 'not found' }); return; }
        if (!hookLimit.allow(from, now())) { json(res, 429, { error: 'too many requests; wait a minute' }); return; }
        const r = await hook({ root: ctx.root, home: ctx.home, audit, http, now, env: ctx.env ?? process.env, botKeys, ...(ctx.linked ? { linked: ctx.linked } : {}) }, req.headers, await readBody(req, MAX_BODY), from);
        json(res, r.status, r.body ?? {});
        return;
      }

      if (path.startsWith('/api/')) {
        const auth = req.headers.authorization;
        const bearer = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
        if (method === 'POST' && path === '/api/signin') {
          if (!signinLimit.allow(from, now())) { json(res, 429, { error: 'too many sign-in attempts; wait a minute' }); return; }
          const { id, flow } = await startFlow(from);
          json(res, 200, { flow: id, userCode: flow.userCode, verificationUri: flow.verificationUri, interval: flow.interval, expiresIn: Math.round((flow.expiresAt - now()) / 1000) });
          return;
        }
        if (method === 'POST' && path === '/api/signin/poll') {
          if (!pollLimit.allow(from, now())) { json(res, 429, { error: 'too many checks; slow down' }); return; }
          let flowId: string | undefined;
          try { const b = JSON.parse(await readBody(req, 4096)) as { flow?: unknown }; flowId = typeof b.flow === 'string' ? b.flow : undefined; } catch { /* answered below */ }
          try {
            const r = await pollFlow(flowId);
            if ('waiting' in r) { json(res, 202, { status: 'pending', interval: r.waiting }); return; }
            json(res, 200, { status: 'ok', session: r.session, employee: r.who.employee.id, expiresIn: sessionRule(ctx.root).max / 1000 });
          } catch (e) { json(res, 403, { error: (e as Error).message }); }
          return;
        }
        if (method === 'POST' && path === '/api/pair/claim') {
          if (!claimLimit.allow(from, now())) { json(res, 429, { error: 'too many pairing attempts from here; wait a minute' }); return; }
          let b: { code?: unknown; name?: unknown } = {};
          try { b = JSON.parse(await readBody(req, 4096)) as typeof b; } catch { /* answered below */ }
          const r = claim(b.code, b.name, from);
          if ('error' in r) { json(res, r.status, { error: r.error }); return; }
          json(res, 200, { token: r.token, device: r.device.id, name: r.device.name, employee: r.person.employee.id, expiresIn: Math.round((r.device.created + DEVICE_MAX_MS - now()) / 1000) });
          return;
        }
        const signedIn = checkSession(sessions, ctx.root, bearer, now());
        const phone = signedIn ? undefined : checkDevice(devices, ctx.root, bearer, now());
        // A computer's key for posts opens those addresses and no other.
        const forPosts = POSTS_API.has(path) ? checkDevice(devices, ctx.root, bearer, now(), 'posts')?.person : undefined;
        if (phone) {
          // A paired phone reads and answers its person's own Inbox and can sign itself out; nothing else.
          if (!requestLimit.allow(phone.person.employee.id, now())) { json(res, 429, { error: 'too many requests; wait a minute' }); return; }
          if (method === 'POST' && path === '/api/signout') { endDevice(devices, bearer!); unsubscribe(pushes, phone.device.id); appendAudit(audit, { who: phone.person.employee.id, what: 'phone signed out', scope: 'self', outcome: 'ok', from, detail: phone.device.id }); json(res, 200, { status: 'signed out' }); return; }
          if (method === 'POST' && path === '/api/decisions') {
            let b: Record<string, unknown> = {};
            try { b = JSON.parse(await readBody(req, 4096)) as Record<string, unknown>; } catch { /* answered by the checks */ }
            const r = decide(phone.person.employee.id, b, phone.device.id, from);
            json(res, r.status, r.body);
            return;
          }
          if (method === 'GET' && path === '/api/decisions') { json(res, 200, { decisions: decisionsOf(ctx.home, phone.person.employee.id) }); return; }
          if (method === 'POST' && path === '/api/changes') {
            let b: Record<string, unknown> = {};
            try { b = JSON.parse(await readBody(req, 4096)) as Record<string, unknown>; } catch { /* answered by the checks */ }
            const r = change(phone.person.employee.id, b, phone.device.id, from);
            json(res, r.status, r.body);
            return;
          }
          if (method === 'GET' && path === '/api/changes') { json(res, 200, { changes: changesOf(ctx.home, phone.person.employee.id) }); return; }
          if (method === 'GET' && path === '/api/inbox') {
            const all = inboxesOf(ctx.home, phone.person.employee.id);
            appendAudit(audit, { who: phone.person.employee.id, what: 'inbox read', scope: 'self', outcome: 'ok', from, detail: `${phone.device.id}: ${all.length} workspace(s)` });
            json(res, 200, { who: phone.person.employee.id, workspaces: all });
            return;
          }
          appendAudit(audit, { who: phone.person.employee.id, what: 'phone request', scope: 'self', outcome: 'refused', from, detail: `${phone.device.id} ${method} ${path.slice(0, 60)}` });
          json(res, 403, { error: 'a paired phone reads and answers your Inbox only' });
          return;
        }
        const who = signedIn ?? forPosts;
        if (!who) { json(res, 401, { error: 'sign in to the hub first' }); return; }
        if (!requestLimit.allow(who.employee.id, now())) { json(res, 429, { error: 'too many requests; wait a minute' }); return; }
        if (method === 'POST' && path === '/api/signout') { endSession(sessions, bearer!); appendAudit(audit, { who: who.employee.id, what: 'sign-out', scope: 'company', outcome: 'ok', from }); json(res, 200, { status: 'signed out' }); return; }
        if (method === 'POST' && path === '/api/reports') {
          let raw: unknown;
          try { raw = JSON.parse(await readBody(req, MAX_BODY)); } catch (e) { json(res, 400, { error: (e as Error).message === 'too large' ? 'the report is too large' : 'the report is not JSON' }); return; }
          const r = receiveReport(raw, who, from);
          json(res, r.status, r.body);
          return;
        }
        if (method === 'POST' && path === '/api/push') {
          // A notification for this person's own paired phones: a title and where it came from, nothing else.
          let b: Record<string, unknown> = {};
          try { b = JSON.parse(await readBody(req, 4096)) as Record<string, unknown>; } catch { /* answered below */ }
          const note = pushPayload(b.title, b.source);
          if (!note) { json(res, 400, { error: 'a notification needs a title' }); return; }
          const subs = subscriptionsOf(pushes, who.employee.id, listDevices(devices, who.employee.id, now()).map((d) => d.id));
          const keys = subs.length ? pushKeys(ctx.home) : undefined;
          let sent = 0; let gone = 0;
          for (const s of subs) {
            try {
              const status = await sendPush(http, s, note, keys!, ctx.origin, now());
              if (status === 404 || status === 410) { dropEndpoint(pushes, s.endpoint); gone++; } else if (status >= 200 && status < 300) sent++;
            } catch { /* counted as not sent */ }
          }
          appendAudit(audit, { who: who.employee.id, what: 'push', scope: 'self', outcome: !subs.length || sent ? 'ok' : 'failed', from, detail: `${sent} of ${subs.length} phone(s)${gone ? `, ${gone} no longer subscribed` : ''}` });
          if (subs.length && !sent && gone < subs.length) { json(res, 502, { error: 'no phone took the notification; it will be tried again' }); return; }
          json(res, 200, { phones: subs.length, sent });
          return;
        }
        if (method === 'POST' && path === '/api/pair') {
          const code = createPairCode(devices, who, now());
          appendAudit(audit, { who: who.employee.id, what: 'phone pairing code', scope: 'self', outcome: 'ok', from });
          json(res, 200, { code, expiresIn: PAIR_CODE_MS / 1000 });
          return;
        }
        if (method === 'GET' && path === '/api/devices') {
          json(res, 200, { devices: listDevices(devices, who.employee.id, now()) });
          return;
        }
        if (method === 'POST' && path === '/api/devices/revoke') {
          let id = '';
          try { const b = JSON.parse(await readBody(req, 4096)) as { id?: unknown }; id = typeof b.id === 'string' ? b.id : ''; } catch { /* answered below */ }
          try {
            const d = revokeDevice(devices, who, id);
            unsubscribe(pushes, d.id);
            appendAudit(audit, { who: who.employee.id, what: 'phone revoked', scope: 'self', outcome: 'ok', from, detail: `${d.id} of ${d.employee}` });
            json(res, 200, { revoked: d.id, employee: d.employee });
          } catch (e) {
            appendAudit(audit, { who: who.employee.id, what: 'phone revoked', scope: 'self', outcome: 'refused', from, detail: `${id.slice(0, 40)}: ${(e as Error).message.slice(0, 80)}` });
            json(res, (e as Error).message.startsWith('refused') ? 403 : 404, { error: (e as Error).message });
          }
          return;
        }
        if (method === 'POST' && path === '/api/posts/key' && signedIn) {
          let b: Record<string, unknown> = {};
          try { b = JSON.parse(await readBody(req, 4096)) as Record<string, unknown>; } catch { /* the name is optional */ }
          const key = postsKey(devices, who, b.name, now(), from);
          appendAudit(audit, { who: who.employee.id, what: 'posts key given', scope: 'self', outcome: 'ok', from, detail: '' });
          json(res, 200, { key });
          return;
        }
        if (method === 'POST' && (path === '/api/media' || path === '/api/media/close')) {
          let b: Record<string, unknown> = {};
          try { b = JSON.parse(await readBody(req, Math.ceil(MEDIA_BYTES * 1.4))) as Record<string, unknown>; } catch { /* answered by the checks */ }
          const what = path === '/api/media' ? 'picture opened' : 'picture closed';
          try {
            const body = path === '/api/media' ? hostPicture(ctx.home, who.employee.id, b.picture, now()) : { closed: closePicture(ctx.home, who.employee.id, b.path, now()) };
            appendAudit(audit, { who: who.employee.id, what, scope: 'self', outcome: 'ok', from, detail: '' });
            json(res, 200, body);
          } catch (e) {
            appendAudit(audit, { who: who.employee.id, what, scope: 'self', outcome: 'refused', from, detail: (e as Error).message.slice(0, 100) });
            json(res, 400, { error: (e as Error).message });
          }
          return;
        }
        if (method === 'POST' && (path === '/api/posts' || path === '/api/posts/settle')) {
          // A computer asks for answers to one of its posts, or says what it did with one. A phone cannot do either.
          let b: Record<string, unknown> = {};
          try { b = JSON.parse(await readBody(req, 16_384)) as Record<string, unknown>; } catch { /* answered by the checks */ }
          const what = path === '/api/posts' ? 'post asked' : 'post answer settled';
          try {
            const body = path === '/api/posts' ? { key: openAsk(ctx.home, who.employee.id, b, now()), reachable: reachable(ctx.home, (b.approvers as string[]).filter((a) => typeof a === 'string'), now()) } : { state: settleAnswer(ctx.home, who.employee.id, b).state };
            appendAudit(audit, { who: who.employee.id, what, scope: 'self', outcome: 'ok', from, detail: String(b.post ?? b.by ?? '').slice(0, 60) });
            json(res, 200, body);
          } catch (e) {
            appendAudit(audit, { who: who.employee.id, what, scope: 'self', outcome: 'refused', from, detail: (e as Error).message.slice(0, 100) });
            json(res, 400, { error: (e as Error).message });
          }
          return;
        }
        if (method === 'GET' && path === '/api/posts') {
          json(res, 200, { answers: answersFor(ctx.home, who.employee.id, url.searchParams.get('workspace') ?? '') });
          return;
        }
        if (method === 'POST' && (path === '/api/messages' || path === '/api/messages/done')) {
          // A computer says whom it is writing to, or that it has the replies it read.
          let b: Record<string, unknown> = {};
          try { b = JSON.parse(await readBody(req, 16_384)) as Record<string, unknown>; } catch { /* answered by the checks */ }
          try {
            if (path === '/api/messages/done') { json(res, 200, { dropped: dropReplies(ctx.home, who.employee.id, b.ids) }); return; }
            noteSent(ctx.home, who.employee.id, b, now());
            appendAudit(audit, { who: who.employee.id, what: 'message sent', scope: 'self', outcome: 'ok', from, detail: `to ${String(b.to)}` });
            json(res, 200, { reachable: reachable(ctx.home, [String(b.to)], now()).length > 0 });
          } catch (e) { json(res, 400, { error: (e as Error).message }); }
          return;
        }
        if (method === 'GET' && path === '/api/messages') {
          json(res, 200, { replies: repliesFor(ctx.home, who.employee.id, url.searchParams.get('workspace') ?? '') });
          return;
        }
        if (method === 'POST' && path === '/api/decisions') {
          let b: Record<string, unknown> = {};
          try { b = JSON.parse(await readBody(req, 4096)) as Record<string, unknown>; } catch { /* answered by the checks */ }
          const r = decide(who.employee.id, b, 'browser', from);
          json(res, r.status, r.body);
          return;
        }
        if (method === 'GET' && path === '/api/decisions') {
          const ws = url.searchParams.get('workspace') ?? undefined;
          json(res, 200, { who: who.employee.id, decisions: decisionsOf(ctx.home, who.employee.id, ws) });
          return;
        }
        if (method === 'POST' && path === '/api/changes') {
          let b: Record<string, unknown> = {};
          try { b = JSON.parse(await readBody(req, 4096)) as Record<string, unknown>; } catch { /* answered by the checks */ }
          const r = change(who.employee.id, b, 'browser', from);
          json(res, r.status, r.body);
          return;
        }
        if (method === 'GET' && path === '/api/changes') {
          const ws = url.searchParams.get('workspace') ?? undefined;
          json(res, 200, { who: who.employee.id, changes: changesOf(ctx.home, who.employee.id, ws) });
          return;
        }
        if (method === 'POST' && path === '/api/changes/settle') {
          // Only a signed-in computer settles a change; a phone cannot say its own change was made.
          let b: Record<string, unknown> = {};
          try { b = JSON.parse(await readBody(req, 8192)) as Record<string, unknown>; } catch { /* answered below */ }
          try {
            const c = settleChange(ctx.home, who.employee.id, b.id, b.outcome, b.detail, now());
            appendAudit(audit, { who: who.employee.id, what: 'change settled', scope: 'self', outcome: 'ok', from, detail: `${c.id}: ${c.state} ${c.workspace} ${c.target}` });
            json(res, 200, { change: c.id, state: c.state });
          } catch (e) {
            appendAudit(audit, { who: who.employee.id, what: 'change settled', scope: 'self', outcome: 'refused', from, detail: (e as Error).message.slice(0, 100) });
            json(res, 409, { error: (e as Error).message });
          }
          return;
        }
        if (method === 'POST' && path === '/api/decisions/settle') {
          // Only a signed-in computer settles a decision; a phone cannot say its own answer was carried out.
          let b: Record<string, unknown> = {};
          try { b = JSON.parse(await readBody(req, 8192)) as Record<string, unknown>; } catch { /* answered below */ }
          try {
            const d = settleDecision(ctx.home, who.employee.id, b.id, b.outcome, b.detail, now());
            appendAudit(audit, { who: who.employee.id, what: 'decision settled', scope: 'self', outcome: 'ok', from, detail: `${d.id}: ${d.state} ${d.workspace} ${d.item}` });
            json(res, 200, { decision: d.id, state: d.state });
          } catch (e) {
            appendAudit(audit, { who: who.employee.id, what: 'decision settled', scope: 'self', outcome: 'refused', from, detail: (e as Error).message.slice(0, 100) });
            json(res, 409, { error: (e as Error).message });
          }
          return;
        }
        if (method === 'POST' && path === '/api/inbox') {
          // A person's own Inbox summary: kept for them alone, whatever their scopes, and never shown to anyone else.
          let raw: unknown;
          try { raw = JSON.parse(await readBody(req, MAX_BODY)); } catch (e) { json(res, 400, { error: (e as Error).message === 'too large' ? 'the Inbox summary is too large' : 'the Inbox summary is not JSON' }); return; }
          let s;
          try { s = sanitizeInbox(raw); } catch (e) {
            appendAudit(audit, { who: who.employee.id, what: 'inbox sync', scope: 'self', outcome: 'refused', from, detail: (e as Error).message.slice(0, 200) });
            json(res, 400, { error: `not read: ${(e as Error).message}` });
            return;
          }
          storeInbox(ctx.home, who.employee.id, s);
          appendAudit(audit, { who: who.employee.id, what: 'inbox sync', scope: 'self', outcome: 'ok', from, detail: `${s.workspace}: ${s.items.length} item(s), ${s.briefings.length} briefing(s)` });
          json(res, 200, { kept: s.workspace, items: s.items.length });
          return;
        }
        if (method === 'GET' && path === '/api/inbox') {
          // Each workspace with its scope chain from the hub's own tree, so a computer can show a wider scope.
          const t = tree(ctx.root);
          const all = inboxesOf(ctx.home, who.employee.id).map((s) => ({ ...s, chain: place(t, s) }));
          appendAudit(audit, { who: who.employee.id, what: 'inbox read', scope: 'self', outcome: 'ok', from, detail: `${all.length} workspace(s)` });
          json(res, 200, { who: who.employee.id, workspaces: all });
          return;
        }
        if (method === 'POST' && path === '/api/conversations') {
          // A person's own agent conversations: kept for them alone. What was said is never written to the audit trail.
          let raw: unknown;
          try { raw = JSON.parse(await readBody(req, MOST_BODY)); } catch (e) { json(res, 400, { error: (e as Error).message === 'too large' ? 'the conversation is too large' : 'the conversation is not JSON' }); return; }
          try {
            const drop = (raw as { drop?: unknown } | null)?.drop;
            if (typeof drop === 'string') {
              if (dropTalk(ctx.home, who.employee.id, drop)) appendAudit(audit, { who: who.employee.id, what: 'conversation deleted', scope: 'self', outcome: 'ok', from, detail: drop });
              json(res, 200, { dropped: drop });
              return;
            }
            const t = sanitizeTalk(raw);
            if (storeTalk(ctx.home, who.employee.id, t)) appendAudit(audit, { who: who.employee.id, what: 'conversation kept', scope: 'self', outcome: 'ok', from, detail: keyOf(t) });
            json(res, 200, { kept: keyOf(t) });
          } catch (e) { json(res, 400, { error: `not read: ${(e as Error).message}` }); }
          return;
        }
        if (method === 'GET' && path === '/api/view') {
          const v = viewFor(ctx.root, ctx.folder, who.employee.id, now());
          appendAudit(audit, { who: v.who, what: 'hub view', scope: v.reach === 'all' ? 'company' : v.reach.join(' ') || 'none', outcome: 'ok', from, detail: `${v.records.length} record(s)` });
          json(res, 200, { who: v.who, reach: v.reach, records: v.records.map((p) => ({ scope: p.scope, stale: p.stale, report: p.report })), others: v.others });
          return;
        }
        json(res, 404, { error: 'not found' });
        return;
      }

      // Pages: a cookie, never a bearer token, and every post from the hub's own pages.
      const jar = cookies(req);
      if (method === 'POST' && !sameOrigin(req.headers, ctx.origin)) {
        appendAudit(audit, { who: 'unknown', what: 'cross-site post', scope: 'company', outcome: 'refused', from, detail: path.slice(0, 60) });
        send(res, 403, 'Refused: this form did not come from the hub.', 'text/plain');
        return;
      }
      if (method === 'POST' && path === '/signin') {
        const form = new URLSearchParams(await readBody(req, 4096).catch(() => '')), back = backTo(form.get('back'));
        if (!signinLimit.allow(from, now())) { send(res, 429, signInHtml(back, 'Too many sign-in attempts from here. Wait a minute and try again.')); return; }
        const flowCookie = (id: string): Record<string, string> => ({ 'set-cookie': `${FLOW_COOKIE}=${id}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=900` });
        const one = form.get('with') === 'code' ? undefined : ctx.oneClick?.();
        if (one) {
          for (const [k, t] of trips) if (t.expiresAt <= now()) trips.delete(k);
          const id = randomBytes(32).toString('base64url'), state = SIGN_IN_STATE + randomBytes(24).toString('base64url'), verifier = randomBytes(32).toString('base64url');
          trips.set(id, { state, verifier, expiresAt: now() + 900_000, back });
          redirect(res, one.at(state, createHash('sha256').update(verifier).digest('base64url')), flowCookie(id));
          return;
        }
        let started: Awaited<ReturnType<typeof startFlow>>;
        try { started = await startFlow(from, back); } catch (e) { send(res, 502, signInHtml(back, (e as Error).message)); return; }
        send(res, 200, flowHtml(started.flow), undefined, { ...flowCookie(started.id), 'content-security-policy': SIGNIN_CSP });
        return;
      }
      if (method === 'GET' && path === '/signin.js') { send(res, 200, SIGNIN_JS, 'text/javascript; charset=utf-8'); return; }
      // Back from GitHub's own page. Only the browser that left holds the cookie, so nobody is signed in by a link.
      if (method === 'GET' && path === '/connect/person') {
        const id = jar[FLOW_COOKIE], trip = id ? trips.get(id) : undefined;
        if (id) trips.delete(id);
        const over = { 'set-cookie': clear(FLOW_COOKIE) };
        if (!trip || trip.expiresAt <= now() || trip.state !== url.searchParams.get('state')) { send(res, 403, signInHtml('/', 'That sign-in is no longer open. Start again.'), undefined, over); return; }
        if (url.searchParams.get('error')) { send(res, 403, signInHtml(trip.back, 'It was not approved on GitHub, so you are not signed in.'), undefined, over); return; }
        try {
          const one = ctx.oneClick?.();
          if (!one) throw new Error('This server is no longer connected to that GitHub app. Use a code instead.');
          const r = await admit(await one.token(url.searchParams.get('code') ?? '', trip.verifier), from);
          redirect(res, trip.back, signedInCookies(r.session, jar[COOKIE_NAME]));
        } catch (e) { refusedSignIn(from, e); send(res, 403, signInHtml(trip.back, (e as Error).message), undefined, over); }
        return;
      }
      if (method === 'POST' && path === '/signin/poll') {
        const script = String(req.headers.accept ?? '') === 'application/json', id = jar[FLOW_COOKIE], back = (id ? flows.get(id)?.back : undefined) ?? '/';
        if (!pollLimit.allow(from, now())) { if (script) json(res, 200, { waiting: 20 }); else send(res, 429, signInHtml(back, 'Too many checks. Wait a minute.')); return; }
        try {
          const r = await pollFlow(id);
          if ('waiting' in r) {
            if (script) json(res, 200, { waiting: r.waiting });
            else send(res, 200, flowHtml(flows.get(id!)!, `Not approved yet. Approve it on GitHub, then continue in ${r.waiting} seconds.`), undefined, { 'content-security-policy': SIGNIN_CSP });
            return;
          }
          const made = signedInCookies(r.session, jar[COOKIE_NAME]);
          if (script) send(res, 200, JSON.stringify({ to: back }), 'application/json', made); else redirect(res, back, made);
        } catch (e) {
          const over = { 'set-cookie': clear(FLOW_COOKIE) };
          if (script) send(res, 200, JSON.stringify({ problem: `${(e as Error).message}. Reload this page to start again.` }), 'application/json', over);
          else send(res, 403, signInHtml(back, (e as Error).message), undefined, over);
        }
        return;
      }
      if (method === 'POST' && path === '/pair') {
        if (!claimLimit.allow(from, now())) { send(res, 429, pairHtml('Too many pairing attempts from here. Wait a minute.')); return; }
        const form = new URLSearchParams(await readBody(req, 4096).catch(() => ''));
        const r = claim(form.get('code'), form.get('name'), from);
        if ('error' in r) { send(res, r.status, pairHtml(r.error)); return; }
        redirect(res, '/inbox', { 'set-cookie': `${PHONE_COOKIE}=${r.token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${DEVICE_MAX_MS / 1000}` });
        return;
      }
      if (method === 'POST' && path === '/inbox/signout') {
        const t = jar[PHONE_COOKIE];
        const p = checkDevice(devices, ctx.root, t, now());
        if (p && t) { endDevice(devices, t); unsubscribe(pushes, p.device.id); appendAudit(audit, { who: p.person.employee.id, what: 'phone signed out', scope: 'self', outcome: 'ok', from, detail: p.device.id }); }
        redirect(res, '/pair', { 'set-cookie': clear(PHONE_COOKIE) });
        return;
      }
      if (method === 'GET' && path === '/pair') { send(res, 200, pairHtml()); return; }
      if (method === 'GET' && path === '/sw.js') { send(res, 200, SW_JS, 'text/javascript; charset=utf-8'); return; }
      if (method === 'GET' && path === '/push.js') { send(res, 200, PUSH_JS, 'text/javascript; charset=utf-8'); return; }
      if (method === 'GET' && path === '/manifest.webmanifest') { send(res, 200, JSON.stringify(MANIFEST), 'application/manifest+json'); return; }
      if (method === 'GET' && ICONS[path]) {
        let icon: Buffer;
        try { icon = readFileSync(new URL(`../../../${ICONS[path]}`, import.meta.url)); } catch { send(res, 404, 'Not found.', 'text/plain'); return; }
        res.writeHead(200, { ...HEADERS, 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' });
        res.end(icon);
        return;
      }
      if (path === '/inbox' || path.startsWith('/inbox/')) {
        const p = checkDevice(devices, ctx.root, jar[PHONE_COOKIE], now());
        if (!p) { redirect(res, '/pair', jar[PHONE_COOKIE] ? { 'set-cookie': clear(PHONE_COOKIE) } : {}); return; }
        const me = p.person.employee.id;
        if (!requestLimit.allow(me, now())) { send(res, 429, 'Too many requests. Wait a minute.', 'text/plain'); return; }
        if (method === 'POST' && path === '/inbox/decide') {
          const form = Object.fromEntries(new URLSearchParams(await readBody(req, 4096).catch(() => '')));
          const r = decide(me, form, p.device.id, from);
          if (r.status === 200) { redirect(res, '/inbox'); return; }
          send(res, r.status, inboxHtml(me, inboxesOf(ctx.home, me), decisionsOf(ctx.home, me), `Not kept: ${String(r.body.error)}.`));
          return;
        }
        if (method === 'POST' && path === '/inbox/change') {
          const form = Object.fromEntries(new URLSearchParams(await readBody(req, 4096).catch(() => '')));
          const r = change(me, form, p.device.id, from);
          if (r.status === 200) { redirect(res, '/inbox/roles'); return; }
          send(res, r.status, rolesHtml(me, inboxesOf(ctx.home, me), changesOf(ctx.home, me), `Not kept: ${String(r.body.error)}.`));
          return;
        }
        if (method === 'GET' && path === '/inbox/alerts') {
          send(res, 200, alertsHtml(me, subscriptionsOf(pushes, me, [p.device.id]).length > 0), undefined, { 'content-security-policy': PUSH_CSP });
          return;
        }
        if (method === 'POST' && (path === '/inbox/push' || path === '/inbox/push/off')) {
          if (path === '/inbox/push/off') {
            const had = unsubscribe(pushes, p.device.id);
            appendAudit(audit, { who: me, what: 'push off', scope: 'self', outcome: 'ok', from, detail: `${p.device.id}${had ? '' : ', was not on'}` });
            json(res, 200, { status: 'off' });
            return;
          }
          let raw: unknown;
          try { raw = JSON.parse(await readBody(req, 4096)); } catch { raw = undefined; }
          const s = checkSubscription(raw);
          if ('error' in s) {
            appendAudit(audit, { who: me, what: 'push on', scope: 'self', outcome: 'refused', from, detail: `${p.device.id}: ${s.error.slice(0, 80)}` });
            json(res, 400, { error: s.error });
            return;
          }
          subscribe(pushes, p.device.id, me, s, now());
          appendAudit(audit, { who: me, what: 'push on', scope: 'self', outcome: 'ok', from, detail: `${p.device.id} via ${new URL(s.endpoint).hostname}` });
          json(res, 200, { status: 'on' });
          return;
        }
        if (method === 'GET' && path === '/inbox/role') {
          const w = inboxesOf(ctx.home, me).find((x) => x.workspace === url.searchParams.get('workspace'));
          const r = w?.roles.find((x) => x.name === url.searchParams.get('role') && x.state === 'off');
          if (!w || !r) { redirect(res, '/inbox/roles'); return; }
          send(res, 200, roleOnHtml(w.workspace, r));
          return;
        }
        if (method === 'GET' && path === '/inbox/confirm') {
          const w = inboxesOf(ctx.home, me).find((x) => x.workspace === url.searchParams.get('workspace'));
          const it = w?.items.find((i) => i.id === url.searchParams.get('item') && i.kind === 'review');
          if (!w || !it) { redirect(res, '/inbox'); return; }
          send(res, 200, confirmHtml(w.workspace, it));
          return;
        }
        const view = PHONE_PAGES.find(([, href]) => href === path);
        if (method === 'GET' && view) {
          const all = inboxesOf(ctx.home, me);
          appendAudit(audit, { who: me, what: 'inbox read', scope: 'self', outcome: 'ok', from, detail: `${p.device.id}: ${view[0].toLowerCase()}, ${all.length} workspace(s)` });
          send(res, 200, view[0] === 'Inbox' ? inboxHtml(me, all, decisionsOf(ctx.home, me))
            : view[0] === 'Roles' ? rolesHtml(me, all, changesOf(ctx.home, me))
            : view[0] === 'Reports' ? briefingsHtml(me, all)
            : view[0] === 'Projects' ? projectsHtml(me, all)
            : view[0] === 'Work' ? workHtml(me, all)
            : view[0] === 'Connections' ? connectionsHtml(me, all)
            : runsHtml(me, all));
          return;
        }
        send(res, 404, 'Not found.', 'text/plain');
        return;
      }
      const sessionId = jar[COOKIE_NAME];
      const who = checkSession(sessions, ctx.root, sessionId, now());
      if (method === 'POST' && path === '/signout') {
        if (who && sessionId) { endSession(sessions, sessionId); appendAudit(audit, { who: who.employee.id, what: 'sign-out', scope: 'company', outcome: 'ok', from }); }
        redirect(res, '/', { 'set-cookie': clear(COOKIE_NAME) });
        return;
      }
      if (method !== 'GET') { send(res, 405, 'Not allowed.', 'text/plain'); return; }
      if (path === '/') {
        if (!who) { send(res, 200, signInHtml(backTo(url.searchParams.get('back'))), undefined, sessionId ? { 'set-cookie': clear(COOKIE_NAME) } : {}); return; }
        if (!requestLimit.allow(who.employee.id, now())) { send(res, 429, 'Too many requests. Wait a minute.', 'text/plain'); return; }
        const v = viewFor(ctx.root, ctx.folder, who.employee.id, now());
        appendAudit(audit, { who: v.who, what: 'hub view', scope: v.reach === 'all' ? 'company' : v.reach.join(' ') || 'none', outcome: 'ok', from, detail: `${v.records.length} record(s)` });
        send(res, 200, viewHtml(v, who));
        return;
      }
      if (path === '/audit') {
        if (!who) { redirect(res, '/'); return; }
        if (!readsAudit(who.authority)) {
          appendAudit(audit, { who: who.employee.id, what: 'audit read', scope: 'company', outcome: 'refused', from });
          send(res, 403, page('Audit trail', '<p>The audit trail is for company owners, system administrators and auditors.</p>'));
          return;
        }
        const check = verifyAudit(audit);
        const rows = readAudit(audit).slice(-200).reverse().map((e) => `<tr><td>${esc(e.at)}</td><td>${esc(e.who)}</td><td>${esc(e.what)}</td><td>${esc(e.outcome)}</td><td>${esc(e.scope)}</td><td>${esc(e.from ?? '')}</td><td>${esc(e.detail ?? '')}</td></tr>`).join('');
        appendAudit(audit, { who: who.employee.id, what: 'audit read', scope: 'company', outcome: 'ok', from });
        send(res, 200, page('Audit trail', `<h1>Audit trail</h1><p>${check.ok ? `Whole: ${check.entries} entries.` : `Broken: ${esc(check.problem)}.`} <a href="/">Back</a></p><table><tr><th>When</th><th>Who</th><th>What</th><th>Outcome</th><th>Scope</th><th>From</th><th>Detail</th></tr>${rows}</table>`, 'wide'));
        return;
      }
      send(res, 404, 'Not found.', 'text/plain');
    } catch (e) {
      if (!res.headersSent) send(res, 500, 'The hub could not answer.', 'text/plain');
      appendAudit(audit, { who: 'unknown', what: 'error', scope: 'company', outcome: 'failed', from, detail: (e as Error).message.slice(0, 200) });
    }
  };
}

/** Loads a renewed certificate and key into a running listener, after the same checks as at start; open sessions stay. */
export function reloadCertificate(server: Server, o: ListenerOptions): string[] {
  const problems = listenerProblems(o);
  if (problems.length) return problems;
  server.setSecureContext({ cert: readFileSync(o.cert), key: readFileSync(o.key), minVersion: 'TLSv1.2' });
  return [];
}

/** Starts the hub's TLS listener, after `listenerProblems` comes back empty. Plain HTTP is never served. */
export function serveHub(o: ListenerOptions & { folder: string; home: string; http?: Http }): Promise<Server> {
  const problems = listenerProblems(o);
  if (problems.length) return Promise.reject(new Error(`refused to start the hub:\n- ${problems.join('\n- ')}`));
  const handler = createHubHandler({ root: o.root, folder: o.folder, home: o.home, origin: new URL(o.origin).origin, ...(o.http ? { http: o.http } : {}) });
  const server = createHttps({ cert: readFileSync(o.cert), key: readFileSync(o.key), minVersion: 'TLSv1.2' }, (req, res) => void handler(req, res));
  server.headersTimeout = 20_000;
  server.requestTimeout = 30_000;
  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(o.port, o.host, () => { server.off('error', fail); ok(server); });
  });
}
