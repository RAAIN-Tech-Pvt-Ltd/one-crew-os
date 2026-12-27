/**
 * A reporting machine's side of the hub's network listener: sign in through the hub with GitHub's device flow, keep the
 * hub session in a file only this account can read, and send this workspace's report through it.
 */
import { hostname } from 'node:os';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Decision, Outcome } from './decisions.ts';
import type { Change } from './changes.ts';
import type { InboxSummary } from './inbox.ts';
import { dataHome } from '../paths.ts';
import type { SecretStore } from '../storage/types.ts';
import type { PostAnswer } from './posts.ts';
import type { Reply } from './replies.ts';
import type { HubReport } from './report.ts';
import { httpFetch, type Http, type Sleep } from './signin.ts';

const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The hub's address, https only, as an origin. */
export function hubOrigin(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { throw new Error(`${url} is not an address`); }
  if (u.protocol !== 'https:') throw new Error('the hub is reached over https only');
  return u.origin;
}

const fileFor = (home: string, origin: string): string => join(home, 'hub', 'remote', `${new URL(origin).host.replace(/[^\w.-]+/g, '_')}.session`);
export const remoteSession = (home: string, origin: string): string | undefined => { const f = fileFor(home, origin); return existsSync(f) ? readFileSync(f, 'utf8').trim() || undefined : undefined; };

async function call(http: Http, origin: string, path: string, init: { method: 'GET' | 'POST'; body?: unknown; session?: string }): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.session) headers.authorization = `Bearer ${init.session}`;
  const res = await http(`${origin}${path}`, { method: init.method, headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });
  let body: Record<string, unknown> = {};
  try { body = (await res.json()) as Record<string, unknown>; } catch { /* no body */ }
  return { status: res.status, body };
}

/** Signs in to a hub: shows the GitHub code, waits for approval, keeps the session. */
export async function remoteSignin(url: string, home: string, out: (t: string) => void, http: Http = httpFetch, sleep: Sleep = realSleep): Promise<string> {
  const origin = hubOrigin(url);
  const start = await call(http, origin, '/api/signin', { method: 'POST', body: {} });
  if (start.status !== 200 || typeof start.body.flow !== 'string') throw new Error(`the hub refused to start a sign-in: ${String(start.body.error ?? start.status)}`);
  out(`Open ${String(start.body.verificationUri)} and type ${String(start.body.userCode)}. Waiting for you to approve...`);
  let interval = Number(start.body.interval) || 5;
  const deadline = Number(start.body.expiresIn) || 900;
  for (let waited = 0; waited < deadline; waited += interval) {
    await sleep(interval * 1000);
    const p = await call(http, origin, '/api/signin/poll', { method: 'POST', body: { flow: start.body.flow } });
    if (p.status === 202) { interval = Math.max(1, Number(p.body.interval) || interval); continue; }
    if (p.status !== 200 || typeof p.body.session !== 'string') throw new Error(String(p.body.error ?? `the hub answered ${p.status}`));
    const f = fileFor(home, origin);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, p.body.session, { mode: 0o600 });
    return String(p.body.employee);
  }
  throw new Error('the sign-in code expired before it was approved; start again');
}

export async function remoteSignout(url: string, home: string, http: Http = httpFetch): Promise<boolean> {
  const origin = hubOrigin(url);
  const s = remoteSession(home, origin);
  if (!s) return false;
  rmSync(fileFor(home, origin), { force: true });
  await call(http, origin, '/api/signout', { method: 'POST', session: s }).catch(() => undefined);
  return true;
}

/** Sends a report through the signed-in session; the hub's answer, or why it refused. */
export async function sendReport(url: string, report: HubReport, home: string, http: Http = httpFetch): Promise<{ filed: string; scope: string }> {
  const origin = hubOrigin(url);
  const s = remoteSession(home, origin);
  if (!s) throw new Error(`sign in to ${origin} first: onecrew hub signin --hub ${origin}`);
  const r = await call(http, origin, '/api/reports', { method: 'POST', body: report, session: s });
  if (r.status === 401) { rmSync(fileFor(home, origin), { force: true }); throw new Error(`your session on ${origin} ended; sign in again with onecrew hub signin --hub ${origin}`); }
  if (r.status !== 200) throw new Error(String(r.body.error ?? `the hub answered ${r.status}`));
  return { filed: String(r.body.filed), scope: String(r.body.scope) };
}

/** Sends this workspace's Inbox summary through the signed-in session; the hub keeps it for this person alone. */
export async function sendInbox(url: string, summary: InboxSummary, home: string, http: Http = httpFetch): Promise<{ kept: string; items: number }> {
  const origin = hubOrigin(url);
  const s = remoteSession(home, origin);
  if (!s) throw new Error(`sign in to ${origin} first: onecrew hub signin --hub ${origin}`);
  const r = await call(http, origin, '/api/inbox', { method: 'POST', body: summary, session: s });
  if (r.status === 401) { rmSync(fileFor(home, origin), { force: true }); throw new Error(`your session on ${origin} ended; sign in again with onecrew hub signin --hub ${origin}`); }
  if (r.status !== 200) throw new Error(String(r.body.error ?? `the hub answered ${r.status}`));
  return { kept: String(r.body.kept), items: Number(r.body.items) || 0 };
}

/** Keeps one of this person's agent conversations on the server, or takes one back. */
export async function sendTalk(url: string, home: string, body: object, http: Http = httpFetch): Promise<void> {
  await signedCall(url, home, '/api/conversations', { method: 'POST', body }, http).catch((e: Error) => { throw e.message === 'not found' ? new Error(`${new URL(url).host} runs a version that cannot keep conversations yet`) : e; });
}

/** Calls the hub as the signed-in person; a 401 drops the dead session. */
async function signedCall(url: string, home: string, path: string, init: { method: 'GET' | 'POST'; body?: unknown }, http: Http): Promise<Record<string, unknown>> {
  const origin = hubOrigin(url);
  const s = remoteSession(home, origin);
  if (!s) throw new Error(`sign in to ${origin} first: onecrew hub signin --hub ${origin}`);
  const r = await call(http, origin, path, { ...init, session: s });
  if (r.status === 401) { rmSync(fileFor(home, origin), { force: true }); throw new Error(`your session on ${origin} ended; sign in again with onecrew hub signin --hub ${origin}`); }
  if (r.status !== 200) throw new Error(String(r.body.error ?? `the hub answered ${r.status}`));
  return r.body;
}

/** A pairing code for a phone, from the hub: five minutes, once. */
export async function pairCode(url: string, home: string, http: Http = httpFetch): Promise<{ code: string; expiresIn: number }> {
  const b = await signedCall(url, home, '/api/pair', { method: 'POST', body: {} }, http);
  return { code: String(b.code), expiresIn: Number(b.expiresIn) || 0 };
}

export interface PairedPhone { id: string; name: string; created: number; seen: number; from?: string }

/** This person's paired phones on the hub. */
export async function pairedPhones(url: string, home: string, http: Http = httpFetch): Promise<PairedPhone[]> {
  const b = await signedCall(url, home, '/api/devices', { method: 'GET' }, http);
  return (Array.isArray(b.devices) ? b.devices : []) as PairedPhone[];
}

/** Ends one paired phone at once. */
export async function revokePhone(url: string, home: string, id: string, http: Http = httpFetch): Promise<string> {
  const b = await signedCall(url, home, '/api/devices/revoke', { method: 'POST', body: { id } }, http);
  return String(b.revoked);
}

/** The answers this person gave on their phone that still wait for this workspace, and who they are on the hub. */
export async function pendingDecisions(url: string, home: string, workspace: string, http: Http = httpFetch): Promise<{ who: string; decisions: Decision[] }> {
  const b = await signedCall(url, home, `/api/decisions?workspace=${encodeURIComponent(workspace)}`, { method: 'GET' }, http);
  return { who: String(b.who), decisions: (Array.isArray(b.decisions) ? b.decisions : []) as Decision[] };
}

/** Tells the hub what this computer did with one decision. */
export async function settleOnHub(url: string, home: string, id: string, outcome: Outcome, detail: string, http: Http = httpFetch): Promise<void> {
  await signedCall(url, home, '/api/decisions/settle', { method: 'POST', body: { id, outcome, detail } }, http);
}

/** The role and automation changes this person made on their phone that still wait for this workspace. */
export async function pendingChanges(url: string, home: string, workspace: string, http: Http = httpFetch): Promise<{ who: string; changes: Change[] }> {
  const b = await signedCall(url, home, `/api/changes?workspace=${encodeURIComponent(workspace)}`, { method: 'GET' }, http);
  return { who: String(b.who), changes: (Array.isArray(b.changes) ? b.changes : []) as Change[] };
}

/** Tells the hub what this computer did with one change. */
export async function settleChangeOnHub(url: string, home: string, id: string, outcome: Outcome, detail: string, http: Http = httpFetch): Promise<void> {
  await signedCall(url, home, '/api/changes/settle', { method: 'POST', body: { id, outcome, detail } }, http);
}

// ---- the hub of this person's company ------------------------------------------------------------------------------

/** Where this person keeps the hub address a wider scope reads from. */
export const hubAddressFile = (home: string): string => join(home, 'hub', 'address');

export function hubAddress(home: string = dataHome()): string | undefined {
  const f = hubAddressFile(home);
  if (!existsSync(f)) return undefined;
  try { return hubOrigin(readFileSync(f, 'utf8').trim()); } catch { return undefined; }
}

/** The question waiting for this person's computer, held by it for a few minutes; undefined when there is none. */
export async function waitingQuestion(url: string, home: string, http: Http = httpFetch): Promise<{ id: string; prompt: string } | undefined> {
  const r = await signedCall(url, home, '/api/asks', { method: 'GET' }, http);
  return typeof r.id === 'string' && typeof r.prompt === 'string' ? { id: r.id, prompt: r.prompt } : undefined;
}
export async function answerQuestion(url: string, home: string, id: string, a: { text?: string; error?: string }, http: Http = httpFetch): Promise<void> {
  await signedCall(url, home, '/api/asks/done', { method: 'POST', body: { id, ...a } }, http);
}

/** Tells the company server how this computer's workspace stands, and gets what its person asked for there, if anything. */
export async function reportComputer(url: string, home: string, report: object, http: Http = httpFetch): Promise<{ id: string; action: string; body: Record<string, unknown> } | undefined> {
  const r = await signedCall(url, home, '/api/computer', { method: 'POST', body: report }, http);
  return typeof r.id === 'string' && typeof r.action === 'string' && typeof r.body === 'object' && r.body !== null ? { id: r.id, action: r.action, body: r.body as Record<string, unknown> } : undefined;
}
export async function settleTask(url: string, home: string, done: { computer: string; id: string; ok: boolean; said: string }, http: Http = httpFetch): Promise<void> {
  await signedCall(url, home, '/api/computer/done', { method: 'POST', body: done }, http);
}

/** Keeps the hub's address for this person; `off` forgets it. Returns the address kept, or undefined. */
export function setHubAddress(url: string, home: string = dataHome()): string | undefined {
  const f = hubAddressFile(home);
  if (url === 'off') { rmSync(f, { force: true }); return undefined; }
  const origin = hubOrigin(url);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, `${origin}\n`, { mode: 0o600 });
  return origin;
}

// ---- company posts and messages -----------------------------------------------------------------------------------------------------

/** How the posts of this computer reach the hub. */
export interface PostsHub { url: string; home: string; secrets: SecretStore; http?: Http }
const DAY = 86_400_000;

/**
 * A call for company posts. They are published while nobody is at the computer, and a person's session ends within the
 * day, so this uses a key of its own: the hub gives one while someone is signed in here, for posts only and for 30 days,
 * and it is renewed whenever they sign in again. It is in the secret store. Without one, the session itself is used.
 */
async function postsCall(h: PostsHub, path: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<Record<string, unknown>> {
  const http = h.http ?? httpFetch, origin = hubOrigin(h.url), name = `hub.${new URL(origin).host.replace(/[^\w.-]+/g, '_')}.posts`;
  const session = remoteSession(h.home, origin);
  const kept = h.secrets.get(name);
  let key = kept ? (JSON.parse(kept) as { key: string; at: number }) : undefined;
  if (session && (!key || Date.now() - key.at > DAY)) {
    const r = await call(http, origin, '/api/posts/key', { method: 'POST', body: { name: hostname() }, session }).catch(() => undefined);
    if (r?.status === 200 && typeof r.body.key === 'string') { try { h.secrets.set(name, JSON.stringify({ key: r.body.key, at: Date.now() })); key = { key: r.body.key, at: Date.now() }; } catch { /* no secret store here: the session does it while it lasts */ } }
  }
  const signIn = `sign in to ${origin} on this computer with: onecrew hub signin --hub ${origin}`;
  const using = key?.key ?? session;
  if (!using) throw new Error(signIn);
  const r = await call(http, origin, path, { ...init, session: using });
  if (r.status === 401) { h.secrets.delete(name); throw new Error(`this computer's key for posts has ended; ${signIn}`); }
  if (r.status !== 200) throw new Error(String(r.body.error ?? `the hub answered ${r.status}`));
  return r.body;
}

/** Asks the hub to take answers to a post from the people named. Gives the key its buttons carry, and who may be written to freely on WhatsApp now. */
export async function askOnHub(h: PostsHub, ask: { workspace: string; post: string; hash: string; topic: string; approvers: string[] }): Promise<{ key: string; reachable: string[] }> {
  const b = await postsCall(h, '/api/posts', { method: 'POST', body: ask });
  return { key: String(b.key), reachable: Array.isArray(b.reachable) ? b.reachable.map(String) : [] };
}
/** The answers people gave in chat to this workspace's posts, still to be applied here. */
export async function chatAnswers(h: PostsHub, workspace: string): Promise<{ key: string; post: string; hash: string; answer: PostAnswer }[]> {
  const b = await postsCall(h, `/api/posts?workspace=${encodeURIComponent(workspace)}`, { method: 'GET' });
  return (Array.isArray(b.answers) ? b.answers : []) as { key: string; post: string; hash: string; answer: PostAnswer }[];
}
export async function settleChatAnswer(h: PostsHub, i: { key: string; by: string; outcome: 'applied' | 'refused'; detail?: string; close: boolean }): Promise<void> {
  await postsCall(h, '/api/posts/settle', { method: 'POST', body: i });
}
/** Tells the hub whom a message goes to, so that their reply finds its way back. Says whether they may be written to freely on WhatsApp now. */
export const noteOnHub = async (h: PostsHub, i: { workspace: string; message: string; to: string }): Promise<boolean> => (await postsCall(h, '/api/messages', { method: 'POST', body: i })).reachable === true;
/** The replies people wrote to this workspace's messages. They stay on the hub until `gotReplies`. */
export async function repliesOnHub(h: PostsHub, workspace: string): Promise<Reply[]> {
  const b = await postsCall(h, `/api/messages?workspace=${encodeURIComponent(workspace)}`, { method: 'GET' });
  return (Array.isArray(b.replies) ? b.replies : []) as Reply[];
}
export const gotReplies = async (h: PostsHub, ids: string[]): Promise<void> => { await postsCall(h, '/api/messages/done', { method: 'POST', body: { ids } }); };
/** Opens a public address on the hub for a picture, for at most an hour. */
export async function hostOnHub(h: PostsHub, bytes: Buffer): Promise<string> {
  return `${hubOrigin(h.url)}${String((await postsCall(h, '/api/media', { method: 'POST', body: { picture: bytes.toString('base64') } })).path)}`;
}
export async function closeOnHub(h: PostsHub, address: string): Promise<void> {
  await postsCall(h, '/api/media/close', { method: 'POST', body: { path: new URL(address).pathname } });
}

/** This person's Inbox summaries on the hub, one per workspace, each with the scope chain the hub placed it in. */
export async function hubInboxes(url: string, home: string, http: Http = httpFetch): Promise<unknown[]> {
  const b = await signedCall(url, home, '/api/inbox', { method: 'GET' }, http);
  return Array.isArray(b.workspaces) ? b.workspaces : [];
}
