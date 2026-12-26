/**
 * The company's own GitHub App. One press makes it: GitHub shows the app this server describes, an owner of the
 * organization accepts it and installs it, and GitHub gives the server its id and key. From then on the server is the
 * app and not a person: each token lasts an hour, reaches only the repositories the app was installed on, and is handed
 * to `gh` and git on the server, so everything that uses them works as with a person's sign-in. People connect their own
 * account through the same app, on a page GitHub shows them, without typing a code.
 */
import { spawnSync } from 'node:child_process';
import { createSign } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { httpFetch, type Http } from '../hub/signin.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';

export interface GitHubApp { id: number; slug: string; clientId: string; clientSecret: string; pem: string; owner: string; installation?: number; at: string }
const file = (home: string): string => join(home, 'host', 'github-app.json');
export const readApp = (home: string): GitHubApp | undefined => readRecord<GitHubApp | undefined>(file(home), undefined);
export const saveApp = (home: string, a: GitHubApp): void => writeJsonAtomic(file(home), a, 0o600);
export const forgetApp = (home: string): void => rmSync(file(home), { force: true });

const API = 'https://api.github.com';
const AGENT = { accept: 'application/vnd.github+json', 'user-agent': 'onecrew', 'x-github-api-version': '2022-11-28' };
export const ORG = /^[A-Za-z\d](?:[A-Za-z\d-]{0,38})$/;

/** What the server does on GitHub, and no more: teams and invitations, records and copies, pull requests, issues and the board, and the checks. */
export const PERMISSIONS = {
  metadata: 'read', administration: 'write', organization_administration: 'write', members: 'write', contents: 'write', workflows: 'write', pull_requests: 'write', issues: 'write', actions: 'write',
  checks: 'read', statuses: 'write', deployments: 'read', vulnerability_alerts: 'read', organization_projects: 'write',
} as const;

/** The description GitHub makes the app from. It has no webhook: the server asks, and nothing has to reach it. */
export function manifest(origin: string, company: string): Record<string, unknown> {
  return {
    name: `OneCrew OS ${company}`.slice(0, 34).trim(), url: origin, public: false,
    description: 'Reads teams, saves the company\'s records and shows pull requests and checks in OneCrew OS.',
    hook_attributes: { url: `${origin}/connect/hook`, active: false },
    redirect_url: `${origin}/connect/github`, callback_urls: [`${origin}/connect/person`], setup_url: `${origin}/connect/installed`, setup_on_update: true,
    default_permissions: PERMISSIONS, default_events: [],
  };
}
export const createAt = (org: string, state: string): string => `https://github.com/organizations/${org}/settings/apps/new?state=${encodeURIComponent(state)}`;
export const installAt = (a: GitHubApp): string => `https://github.com/apps/${a.slug}/installations/new`;

const said = (b: unknown, status: number): string => { const m = (b as { message?: unknown; error_description?: unknown }) ?? {}; return String(m.error_description ?? m.message ?? status).slice(0, 200); };

/** Exchanges the code GitHub sent back for the app's id and key. The code works once and for an hour. */
export async function takeApp(home: string, code: string, http: Http = httpFetch): Promise<GitHubApp> {
  if (!/^[\w-]{10,200}$/.test(code)) throw new Error('GitHub did not send a code; start again');
  const r = await http(`${API}/app-manifests/${code}/conversions`, { method: 'POST', headers: AGENT }), b = (await r.json()) as Record<string, unknown>;
  const owner = (b.owner as { login?: unknown } | undefined)?.login;
  if (r.status !== 201 || typeof b.id !== 'number' || typeof b.pem !== 'string' || typeof b.client_id !== 'string' || typeof b.client_secret !== 'string' || typeof b.slug !== 'string' || typeof owner !== 'string') throw new Error(`GitHub did not hand over the app: ${said(b, r.status)}`);
  const a: GitHubApp = { id: b.id, slug: b.slug, clientId: b.client_id, clientSecret: b.client_secret, pem: b.pem, owner, at: new Date().toISOString() };
  saveApp(home, a);
  return a;
}

const b64 = (s: string | Buffer): string => Buffer.from(s).toString('base64url');
/** Proves to GitHub that this is the app, for ten minutes at most; a minute back, for a clock that runs ahead. */
export function appJwt(a: Pick<GitHubApp, 'id' | 'pem'>, now = Date.now()): string {
  const t = Math.floor(now / 1000), body = `${b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64(JSON.stringify({ iat: t - 60, exp: t + 540, iss: String(a.id) }))}`;
  return `${body}.${b64(createSign('RSA-SHA256').update(body).sign(a.pem))}`;
}

/** Asks GitHub where the app is installed. What an address in the browser says about it is not believed. */
export async function findInstallation(home: string, http: Http = httpFetch, now = Date.now()): Promise<GitHubApp> {
  const a = readApp(home);
  if (!a) throw new Error('the GitHub app is not made yet');
  const r = await http(`${API}/app/installations?per_page=100`, { method: 'GET', headers: { ...AGENT, authorization: `Bearer ${appJwt(a, now)}` } }), b = await r.json();
  if (r.status !== 200) throw new Error(`GitHub refused the app: ${said(b, r.status)}`);
  const found = (b as { id: number; suspended_at?: string | null; account?: { login?: string } }[]).find((i) => i.account?.login?.toLowerCase() === a.owner.toLowerCase() && !i.suspended_at);
  if (!found) throw new Error(`the app is not installed in ${a.owner} yet: press Install and choose the repositories`);
  const next = { ...a, installation: found.id };
  saveApp(home, next);
  return next;
}

export async function installationToken(a: GitHubApp, http: Http = httpFetch, now = Date.now()): Promise<{ token: string; until: number }> {
  const r = await http(`${API}/app/installations/${a.installation}/access_tokens`, { method: 'POST', headers: { ...AGENT, authorization: `Bearer ${appJwt(a, now)}` } });
  const b = (await r.json()) as { token?: unknown; expires_at?: unknown };
  if (r.status !== 201 || typeof b.token !== 'string') throw new Error(r.status === 404 ? `the app is no longer installed in ${a.owner}` : `GitHub gave no access: ${said(b, r.status)}`);
  return { token: b.token, until: Date.parse(String(b.expires_at)) || now + 3_600_000 };
}

// ---- people ---------------------------------------------------------------------------------------------------------

export interface PersonToken { token: string; until?: number; refresh?: string }
export const personAt = (a: GitHubApp, origin: string, state: string, challenge: string): string => `https://github.com/login/oauth/authorize?${new URLSearchParams({ client_id: a.clientId, redirect_uri: `${origin}/connect/person`, state, code_challenge: challenge, code_challenge_method: 'S256' }).toString()}`;

async function exchange(a: GitHubApp, body: Record<string, string>, http: Http, now: number): Promise<PersonToken> {
  const r = await http('https://github.com/login/oauth/access_token', { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: a.clientId, client_secret: a.clientSecret, ...body }).toString() });
  const b = (await r.json()) as { access_token?: unknown; expires_in?: unknown; refresh_token?: unknown };
  if (typeof b.access_token !== 'string') throw new Error(`GitHub ended the sign-in: ${said(b, r.status)}`);
  return { token: b.access_token, ...(Number(b.expires_in) > 0 ? { until: now + Number(b.expires_in) * 1000 } : {}), ...(typeof b.refresh_token === 'string' ? { refresh: b.refresh_token } : {}) };
}
export const personToken = (a: GitHubApp, origin: string, code: string, verifier: string, http: Http = httpFetch, now = Date.now()): Promise<PersonToken> => exchange(a, { code, redirect_uri: `${origin}/connect/person`, code_verifier: verifier }, http, now);
export const renewed = (a: GitHubApp, refresh: string, http: Http = httpFetch, now = Date.now()): Promise<PersonToken> => exchange(a, { grant_type: 'refresh_token', refresh_token: refresh }, http, now);

export async function whoIs(token: string, http: Http = httpFetch): Promise<{ id: number; login: string }> {
  const r = await http(`${API}/user`, { method: 'GET', headers: { ...AGENT, authorization: `Bearer ${token}` } }), b = (await r.json()) as { id?: unknown; login?: unknown };
  if (r.status !== 200 || typeof b.id !== 'number' || typeof b.login !== 'string') throw new Error('GitHub did not say who signed in');
  return { id: b.id, login: b.login };
}

// ---- keeping the server signed in -----------------------------------------------------------------------------------

/** Gives `gh`, and through it git, a token to work with. The token is read from the input, never seen in a list of programs. */
export const TAKE_TOKEN = 'gh auth login --hostname github.com --git-protocol https --insecure-storage --with-token && gh auth setup-git --hostname github.com --force';
/** Signs the app out of `gh`; a person's sign-in from before it is used again when there is one. */
export function dropServer(slug: string): void { spawnSync('gh', ['auth', 'logout', '--hostname', 'github.com', '--user', `${slug}[bot]`], { windowsHide: true, timeout: 20_000 }); }
export type GiveToken = (token: string) => void;
const giveServer: GiveToken = (token) => {
  const { GH_TOKEN: _a, GITHUB_TOKEN: _b, ...env } = process.env;
  const r = spawnSync('sh', ['-c', TAKE_TOKEN], { input: `${token}\n`, encoding: 'utf8', windowsHide: true, timeout: 60_000, env });
  if (r.status !== 0) throw new Error(`the server could not use GitHub's token: ${(r.stderr || r.error?.message || '').trim().split('\n')[0]}`);
};

/** Well inside the hour a token lasts, so a long copy that starts late still ends with a working one. */
const RENEW_MS = 40 * 60_000;
const PERSON_AHEAD_MS = 2 * 3_600_000;

export interface KeeperOptions { home: string; http?: Http; give?: GiveToken; givePerson?: (id: string, token: string) => void; now?: () => number; log?: (t: string) => void }

export class GitHubKeeper {
  private readonly o: KeeperOptions;
  private timer: NodeJS.Timeout | undefined;
  private last = 0;
  problem: string | undefined;
  constructor(o: KeeperOptions) { this.o = o; }
  private get http(): Http { return this.o.http ?? httpFetch; }
  private now(): number { return (this.o.now ?? Date.now)(); }
  private people(): Record<string, PersonToken> { return readRecord(join(this.o.home, 'host', 'github-people.json'), {}); }
  private savePeople(p: Record<string, PersonToken>): void { writeJsonAtomic(join(this.o.home, 'host', 'github-people.json'), p, 0o600); }

  /** The server's own access. `true` once it works; nothing happens on a server whose app is not installed. */
  async renew(force = false): Promise<boolean> {
    const a = readApp(this.o.home);
    if (!a?.installation || (!force && this.now() - this.last < RENEW_MS)) return false;
    try {
      const t = await installationToken(a, this.http, this.now());
      (this.o.give ?? giveServer)(t.token);
      this.last = this.now();
      this.problem = undefined;
      return true;
    } catch (e) { this.problem = (e as Error).message; if (force) throw e; this.o.log?.(`GitHub: ${this.problem}`); return false; }
  }

  keepPerson(id: string, t: PersonToken): void { this.o.givePerson?.(id, t.token); this.savePeople({ ...this.people(), [id]: t }); }

  /** A person's access ends after hours; it is renewed ahead of that while they may still run jobs here. */
  async renewPeople(): Promise<void> {
    const a = readApp(this.o.home);
    if (!a) return;
    for (const [id, t] of Object.entries(this.people())) {
      if (!t.until || !t.refresh || t.until - this.now() > PERSON_AHEAD_MS) continue;
      try { this.keepPerson(id, await renewed(a, t.refresh, this.http, this.now())); } catch (e) {
        this.o.log?.(`${id} has to connect GitHub again: ${(e as Error).message}`);
        const { [id]: _gone, ...rest } = this.people();
        this.savePeople(rest);
      }
    }
  }

  start(): void {
    const round = (): void => { void this.renew().then(() => this.renewPeople()); };
    round();
    this.timer = setInterval(round, 5 * 60_000);
    this.timer.unref();
  }
  stop(): void { clearInterval(this.timer); }
}
