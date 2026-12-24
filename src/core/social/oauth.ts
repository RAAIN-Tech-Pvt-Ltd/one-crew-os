/**
 * Signing in to a social account with OAuth, for the company's own app on each platform. Nothing here keeps anything: it
 * builds the address a person opens, turns the code that comes back into tokens, renews them and takes them back.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Fetch } from '../delivery/services.ts';
import { GRAPH_VERSION } from '../delivery/chat.ts';
import { redact } from '../delivery/sync-io.ts';
import type { Platform } from './types.ts';

/** The version of LinkedIn's API every call names. */
export const LINKEDIN_VERSION = '202609';
export const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;

/** The app the company registered with a platform. */
export interface OAuthApp { clientId: string; secret?: string; redirect: string }
export interface Grant { access: string; refresh?: string; /** Milliseconds. */ expiresAt?: number; refreshUntil?: number; scopes: string[]; user?: string }
/** A page or channel the person can post to. */
export interface Choice { ref: string; label: string; /** The account's own token, where it is not the person's. */ access?: string }

interface Flow {
  authorize: string;
  token: string;
  /** The least that lets it post, find the account and read back what was posted. */
  scopes: string[];
  separator?: ',';
  /** How the code is tied to this computer: PKCE as the standard has it, TikTok's own hex form, or not at all. */
  proof: 'S256' | 'hex' | null;
  extra?: Record<string, string>;
  /** Where the company registers its app, and what to ask for there. */
  register: string;
  /** Platforms that take a plain address on this computer as the place to return to. */
  host: 'localhost' | '127.0.0.1';
}

export const FLOWS: Record<Platform, Flow> = {
  linkedin: { authorize: 'https://www.linkedin.com/oauth/v2/authorization', token: 'https://www.linkedin.com/oauth/v2/accessToken', scopes: ['w_organization_social', 'r_organization_social', 'rw_organization_admin'], proof: null, register: 'linkedin.com/developers, with the Community Management API', host: 'localhost' },
  x: { authorize: 'https://x.com/i/oauth2/authorize', token: 'https://api.x.com/2/oauth2/token', scopes: ['tweet.read', 'tweet.write', 'users.read', 'media.write', 'offline.access'], proof: 'S256', register: 'console.x.com, with user authentication for a native or web app', host: '127.0.0.1' },
  facebook: { authorize: `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`, token: `${GRAPH}/oauth/access_token`, scopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'read_insights'], separator: ',', proof: null, register: 'developers.facebook.com, with Facebook Login', host: 'localhost' },
  instagram: { authorize: `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`, token: `${GRAPH}/oauth/access_token`, scopes: ['pages_show_list', 'pages_read_engagement', 'instagram_basic', 'instagram_content_publish', 'instagram_manage_contents', 'instagram_manage_insights'], separator: ',', proof: null, register: 'developers.facebook.com, with Facebook Login and Instagram', host: 'localhost' },
  youtube: { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', scopes: ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'], proof: 'S256', extra: { access_type: 'offline', prompt: 'consent' }, register: 'console.cloud.google.com, a desktop client with the YouTube Data API on', host: '127.0.0.1' },
  tiktok: { authorize: 'https://www.tiktok.com/v2/auth/authorize/', token: 'https://open.tiktokapis.com/v2/oauth/token/', scopes: ['user.info.basic', 'video.publish', 'video.upload', 'video.list'], separator: ',', proof: 'hex', register: 'developers.tiktok.com, a desktop app with Login Kit and the Content Posting API', host: '127.0.0.1' },
};
const isMeta = (p: Platform): boolean => p === 'facebook' || p === 'instagram';
/** TikTok calls an app's id its key. */
const idField = (p: Platform): string => (p === 'tiktok' ? 'client_key' : 'client_id');

/** The address the person opens, with what has to come back unchanged. */
export function start(p: Platform, app: OAuthApp): { url: string; state: string; verifier: string } {
  const f = FLOWS[p], state = randomBytes(24).toString('base64url'), verifier = randomBytes(48).toString('base64url');
  const q = new URLSearchParams({ response_type: 'code', [idField(p)]: app.clientId, redirect_uri: app.redirect, scope: f.scopes.join(f.separator ?? ' '), state, ...f.extra });
  if (f.proof) { q.set('code_challenge', createHash('sha256').update(verifier).digest(f.proof === 'hex' ? 'hex' : 'base64url')); q.set('code_challenge_method', 'S256'); }
  return { url: `${f.authorize}?${q.toString()}`, state, verifier };
}

/** One call: its JSON and headers, or a platform's own words when it refuses. Every platform puts those in another place. */
export async function send(fetch: Fetch, url: string, init: RequestInit & { headers?: Record<string, string> }, secrets: string[] = []): Promise<{ body: Record<string, unknown>; headers: Headers; status: number }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000), ...init });
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* some answers have none */ }
  const e = body.error, inner = e && typeof e === 'object' ? (e as { message?: string; code?: string | number }) : undefined;
  // TikTok sends an error object with the code `ok` when nothing is wrong.
  if (res.ok && !(typeof e === 'string') && (!inner || inner.code === 'ok')) return { body, headers: res.headers, status: res.status };
  const said = body.error_description ?? inner?.message ?? (typeof e === 'string' ? e : undefined) ?? body.message ?? body.detail ?? '';
  throw new PlatformError(redact(`${new URL(url).hostname} answered ${res.status}${said ? `: ${String(said).slice(0, 300)}` : ''}`, ...secrets.filter(Boolean)), res.status, String(inner?.code ?? e ?? ''), Number(res.headers.get('retry-after')) || undefined);
}
export const call = async (...a: Parameters<typeof send>): Promise<Record<string, unknown>> => (await send(...a)).body;
export class PlatformError extends Error {
  readonly status: number;
  /** The platform's own code for it. */
  readonly code: string;
  readonly retryAfter: number | undefined;
  constructor(message: string, status: number, code: string, retryAfter?: number) { super(message); this.status = status; this.code = code; this.retryAfter = retryAfter; }
}

function grantOf(p: Platform, b: Record<string, unknown>, now: number): Grant {
  if (typeof b.access_token !== 'string' || !b.access_token) throw new Error('the platform sent no token');
  const life = Number(b.expires_in), more = Number(b.refresh_token_expires_in ?? b.refresh_expires_in);
  return {
    access: b.access_token, scopes: String(b.scope ?? '').split(/[\s,]+/).filter(Boolean),
    ...(typeof b.refresh_token === 'string' && b.refresh_token ? { refresh: b.refresh_token } : {}),
    ...(life > 0 ? { expiresAt: now + life * 1000 } : {}), ...(more > 0 ? { refreshUntil: now + more * 1000 } : {}),
    ...(p === 'tiktok' && typeof b.open_id === 'string' ? { user: b.open_id } : {}),
  };
}
/** X takes a private app's secret in the header and nowhere else; the others take it with the rest. */
function form(p: Platform, app: OAuthApp, fields: Record<string, string>): RequestInit & { headers: Record<string, string> } {
  const basic = p === 'x' && app.secret;
  return {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(basic ? { authorization: `Basic ${Buffer.from(`${encodeURIComponent(app.clientId)}:${encodeURIComponent(app.secret!)}`).toString('base64')}` } : {}) },
    body: new URLSearchParams({ ...fields, ...(basic ? {} : { [idField(p)]: app.clientId, ...(app.secret ? { client_secret: app.secret } : {}) }) }).toString(),
  };
}

export async function exchange(fetch: Fetch, p: Platform, app: OAuthApp, code: string, verifier: string, now: number): Promise<Grant> {
  const secrets = [code, verifier, app.secret ?? ''];
  if (isMeta(p)) {
    const get = (q: Record<string, string>) => call(fetch, `${FLOWS[p].token}?${new URLSearchParams({ client_id: app.clientId, client_secret: app.secret ?? '', ...q }).toString()}`, { method: 'GET' }, secrets);
    const short = grantOf(p, await get({ redirect_uri: app.redirect, code }), now);
    // A page's token lasts as long as the person's it was read with, so theirs is made a long one first.
    return { ...grantOf(p, await get({ grant_type: 'fb_exchange_token', fb_exchange_token: short.access }), now), scopes: FLOWS[p].scopes };
  }
  return grantOf(p, await call(fetch, FLOWS[p].token, form(p, app, { grant_type: 'authorization_code', code, redirect_uri: app.redirect, ...(FLOWS[p].proof ? { code_verifier: verifier } : {}) }), secrets), now);
}

/** New tokens for old. A platform that sends no new refresh token means the one it gave before stays good. */
export async function renew(fetch: Fetch, p: Platform, app: OAuthApp, old: Pick<Grant, 'refresh' | 'refreshUntil'>, now: number): Promise<Grant> {
  const g = grantOf(p, await call(fetch, FLOWS[p].token, form(p, app, { grant_type: 'refresh_token', refresh_token: old.refresh! }), [old.refresh!, app.secret ?? '']), now);
  return { ...g, refresh: g.refresh ?? old.refresh!, ...(g.refreshUntil ?? old.refreshUntil ? { refreshUntil: g.refreshUntil ?? old.refreshUntil } : {}) };
}

/** Takes the sign-in back at the platform. False where a platform has no way to: the person does it in their settings there. */
export async function revoke(fetch: Fetch, p: Platform, app: OAuthApp | undefined, t: { access: string; refresh?: string; user?: string }): Promise<boolean> {
  const secrets = [t.access, t.refresh ?? '', t.user ?? '', app?.secret ?? ''];
  if (p === 'linkedin' || !app) return false;
  if (p === 'youtube') await call(fetch, 'https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t.refresh ?? t.access }).toString() }, secrets);
  if (p === 'x') await call(fetch, 'https://api.x.com/2/oauth2/revoke', form(p, app, { token: t.refresh ?? t.access }), secrets);
  if (p === 'tiktok') await call(fetch, 'https://open.tiktokapis.com/v2/oauth/revoke/', form(p, app, { token: t.access }), secrets);
  if (isMeta(p)) await call(fetch, `${GRAPH}/me/permissions`, { method: 'DELETE', headers: { authorization: `Bearer ${t.user ?? t.access}` } }, secrets);
  return true;
}

const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
export const linkedinHeaders = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}`, 'linkedin-version': LINKEDIN_VERSION, 'x-restli-protocol-version': '2.0.0' });

/** What this sign-in can post to: the company pages, the profile, the channel. */
export async function choices(fetch: Fetch, p: Platform, g: Grant): Promise<Choice[]> {
  const bearer = { authorization: `Bearer ${g.access}` }, secrets = [g.access];
  if (p === 'linkedin') {
    const acls = rows((await call(fetch, 'https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=100', { headers: linkedinHeaders(g.access) }, secrets)).elements);
    const refs = [...new Set(acls.map((a) => String(a.organization ?? a.organizationTarget ?? '')))].filter((r) => /^urn:li:organization:\d+$/.test(r));
    if (!refs.length) return [];
    const ids = refs.map((r) => r.split(':').at(-1)!);
    // The names only help the person choose, so a page without one is shown by its number.
    const named = await call(fetch, `https://api.linkedin.com/rest/organizationsLookup?ids=List(${ids.join(',')})`, { headers: linkedinHeaders(g.access) }, secrets).catch(() => ({}));
    const names = ((named as Record<string, unknown>).results ?? {}) as Record<string, { localizedName?: string }>;
    return refs.map((ref, i) => ({ ref, label: names[ids[i]!]?.localizedName ?? `page ${ids[i]}` }));
  }
  if (p === 'x') { const u = (await call(fetch, 'https://api.x.com/2/users/me', { headers: bearer }, secrets)).data as { id: string; username: string }; return [{ ref: u.id, label: `@${u.username}` }]; }
  if (p === 'youtube') return rows((await call(fetch, 'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: bearer }, secrets)).items).map((c) => ({ ref: String(c.id), label: String((c.snippet as { title?: string } | undefined)?.title ?? c.id) }));
  if (p === 'tiktok') { const u = ((await call(fetch, 'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name', { headers: bearer }, secrets)).data as { user?: { open_id?: string; display_name?: string } } | undefined)?.user; return u?.open_id ? [{ ref: u.open_id, label: u.display_name ?? u.open_id }] : []; }
  const pages = rows((await call(fetch, `${GRAPH}/me/accounts?${new URLSearchParams({ fields: `id,name,access_token${p === 'instagram' ? ',instagram_business_account{id,username}' : ''}`, limit: '100' }).toString()}`, { headers: bearer }, secrets)).data);
  if (p === 'facebook') return pages.map((x) => ({ ref: String(x.id), label: String(x.name), access: String(x.access_token) }));
  return pages.flatMap((x) => { const ig = x.instagram_business_account as { id?: string; username?: string } | undefined; return ig?.id ? [{ ref: ig.id, label: `@${ig.username ?? ig.id}`, access: String(x.access_token) }] : []; });
}
