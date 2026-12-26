/**
 * The company's social accounts. The record says which page or channel an account is and until when its sign-in lasts;
 * the tokens are in this computer's secret store and nowhere else. A token is renewed right before it is used, by one
 * process at a time, because some platforms accept a renewal once.
 */
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { Fetch } from '../delivery/services.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { dataHome, workspaceId } from '../paths.ts';
import { addNote, RoleStore } from '../roles/store.ts';
import type { SecretStore } from '../storage/types.ts';
import { secretNamed, secretStore } from '../storage/vault.ts';
import { mayAnswer, POST_ROLE, type Who } from './approval.ts';
import { choices, exchange, FLOWS, PlatformError, renew, revoke, start, type OAuthApp } from './oauth.ts';
import { settingsFile, socialSettings } from './settings.ts';
import type { SocialStore } from './store.ts';
import { ACCOUNT, NeedsPerson, platformOf, type Account, type AccountId, type Platform } from './types.ts';

export interface AccountDesk { root: string; store: SocialStore; home?: string; now: () => number; fetch?: Fetch; env?: NodeJS.ProcessEnv; secrets?: SecretStore; /** A company server's address: the platforms come back there. */ origin?: string }
interface Tokens { access: string; refresh?: string; /** Meta: the person's own token, needed to take the sign-in back. */ user?: string }
interface Pending { account: AccountId; page?: string; by: string; state: string; verifier: string; redirect: string; at: number }

/** Where the platform sends the person back to on this computer, unless the settings name another address. */
export const PORT = 8914;
const FIVE_MINUTES = 300_000, WEEK = 7 * 86_400_000, PENDING_MS = 20 * 60_000;

const secretsOf = (d: AccountDesk): SecretStore => d.secrets ?? secretStore(d.home ?? dataHome(), d.env);
/** Two workspaces on one computer may each have an account of the same name. */
const secretName = (d: AccountDesk, what: string): string => `social.${workspaceId(d.root).slice(-10)}.${what.replace(':', '.')}`;
const readTokens = (d: AccountDesk, id: string): Tokens | undefined => { const s = secretsOf(d).get(secretName(d, id)); return s ? (JSON.parse(s) as Tokens) : undefined; };

/** Where a platform sends the person back to, and where the company registers its app there. */
export const appHelp = (d: Pick<AccountDesk, 'root' | 'origin'>, p: Platform): { redirect: string; register: string } => ({
  redirect: socialSettings(d.root).apps?.[p]?.redirect ?? (d.origin ? `${d.origin}/connect/social` : `http://${FLOWS[p].host}:${PORT}/callback`),
  // A server is a web app to the platforms; a computer is a desktop one.
  register: d.origin ? FLOWS[p].register.replace('a desktop ', 'a web ') : FLOWS[p].register,
});

/** Keeps the company's app for a platform: its id in the settings, its secret in the secret store and nowhere else. */
export function setApp(d: AccountDesk, p: Platform, o: { clientId: string; secret?: string }, who?: Who): void {
  mayAnswer(d.root, undefined, who);
  const clientId = o.clientId.trim(), secret = o.secret?.trim(), name = `${p.toUpperCase()}_SECRET`;
  if (!/^\S{3,300}$/.test(clientId)) throw new Error('the client ID is the one the platform shows for your app, without spaces');
  const settings = socialSettings(d.root), had = settings.apps?.[p], known = had?.secretEnv ?? name;
  if (!secret && p !== 'x' && !(had && secretNamed(known, d.env ?? process.env, () => secretsOf(d)))) throw new Error('the client secret is missing: the platform shows it beside the client ID');
  if (secret) secretsOf(d).set(known, secret);
  const file = settingsFile(d.root), raw = readRecord<Record<string, unknown>>(file, { version: 1 });
  writeJsonAtomic(file, { ...raw, version: 1, apps: { ...settings.apps, [p]: { ...had, clientId, ...(secret || had?.secretEnv ? { secretEnv: known } : {}) } } });
}

/** The company's own app for a platform, with its secret, or what is missing. */
export function appFor(d: Pick<AccountDesk, 'root' | 'home' | 'env' | 'secrets' | 'origin'>, p: Platform): OAuthApp {
  const a = socialSettings(d.root).apps?.[p], { redirect, register } = appHelp(d, p);
  if (!a) throw new NeedsPerson(`no ${p} app is set. Register one at ${register}, with the return address ${redirect}, and add it to ${settingsFile(d.root)}: "apps": {"${p}": {"clientId": "<its id>", "secretEnv": "${p.toUpperCase()}_SECRET"}}`);
  const secret = a.secretEnv ? secretNamed(a.secretEnv, d.env ?? process.env, () => secretsOf(d as AccountDesk)) : undefined;
  if (a.secretEnv && !secret) throw new NeedsPerson(`the ${p} app's secret is missing: set ${a.secretEnv} in the environment, or keep it with onecrew social secret set ${a.secretEnv}`);
  return { clientId: a.clientId, redirect, ...(secret ? { secret } : {}) };
}

/** Starts connecting an account: the address to open, and whether the platform can come back to this computer by itself. */
export function beginConnect(d: AccountDesk, id: string, o: { page?: string; who?: Who }): { url: string; redirect: string; returns: boolean } {
  if (!ACCOUNT.test(id)) throw new Error(`'${id}' is not an account: write <platform>:<name>, such as linkedin:mycompany`);
  // Whoever connects an account decides where the company's posts go, so it takes the people who approve them.
  const who = mayAnswer(d.root, undefined, o.who);
  const app = appFor(d, platformOf(id));
  const s = start(platformOf(id), app);
  const pending: Pending = { account: id as AccountId, ...(o.page ? { page: o.page } : {}), by: who.id, state: s.state, verifier: s.verifier, redirect: app.redirect, at: d.now() };
  secretsOf(d).set(secretName(d, 'pending'), JSON.stringify(pending));
  return { url: s.url, redirect: app.redirect, returns: isLocal(app.redirect) };
}
export const isLocal = (redirect: string): boolean => /^http:\/\/(localhost|127\.0\.0\.1):\d+\//.test(redirect);
const sameText = (a: string, b: string): boolean => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

/** Finishes it with the address the browser came back to. The code in it works once, and only with what was started here. */
export async function finishConnect(d: AccountDesk, address: string, by?: string): Promise<Account> {
  const secrets = secretsOf(d), kept = secrets.get(secretName(d, 'pending'));
  const pending = kept ? (JSON.parse(kept) as Pending) : undefined;
  if (!pending || d.now() - pending.at > PENDING_MS) throw new Error('nothing is being connected, or it took longer than 20 minutes; start again with onecrew social accounts connect <account>');
  let q: URLSearchParams;
  try { q = new URL(address.trim()).searchParams; } catch { throw new Error('that is not the address the browser ended on'); }
  if (by !== undefined && by !== pending.by) throw new Error('refused: someone else started that sign-in');
  if (!sameText(q.get('state') ?? '', pending.state)) throw new Error('refused: that address does not belong to the sign-in started here');
  secrets.delete(secretName(d, 'pending'));
  if (q.get('error')) throw new Error(`the sign-in was refused: ${(q.get('error_description') ?? q.get('error'))!.slice(0, 200)}`);
  const id = pending.account, p = platformOf(id), app = { ...appFor(d, p), redirect: pending.redirect }, net = d.fetch ?? fetch;
  const grant = await exchange(net, p, app, q.get('code') ?? '', pending.verifier, d.now());
  const found = await choices(net, p, grant);
  const listed = found.map((c) => `${c.ref} (${c.label})`).join(', ');
  const chosen = pending.page ? found.find((c) => c.ref === pending.page || c.ref.split(':').at(-1) === pending.page || c.label.toLowerCase() === pending.page!.toLowerCase()) : found.length === 1 ? found[0] : undefined;
  if (!chosen) {
    await revoke(net, p, app, grant).catch(() => undefined);
    throw new Error(!found.length ? `this ${p} sign-in has no page or channel you may post to` : pending.page ? `this sign-in has no page ${pending.page}; it has ${listed}` : `this sign-in has several pages; connect again with --page and one of: ${listed}`);
  }
  // A page's own token has no end of its own; the person's sign-in behind it is what the platform may end.
  const lasting = chosen.access !== undefined;
  const tokens: Tokens = { access: chosen.access ?? grant.access, ...(grant.refresh ? { refresh: grant.refresh } : {}), ...(lasting ? { user: grant.access } : {}) };
  secrets.set(secretName(d, id), JSON.stringify(tokens));
  const account: Account = {
    id, ref: chosen.ref, label: chosen.label, connectedAt: d.now(), connectedBy: pending.by, scopes: grant.scopes,
    ...(!lasting && grant.expiresAt ? { expiresAt: grant.expiresAt } : {}), ...(grant.refreshUntil ? { refreshUntil: grant.refreshUntil } : {}), renews: grant.refresh !== undefined,
  };
  d.store.putAccount(account);
  return account;
}

const again = (id: string): string => `sign in again with: onecrew social accounts connect ${id}`;

/** A token that works now. Renews it first when it ends within five minutes; says who has to do what when it cannot. */
export async function accessToken(d: AccountDesk, id: string): Promise<string> {
  const usable = (a: Account): boolean => a.expiresAt === undefined || a.expiresAt - d.now() > FIVE_MINUTES;
  let account = d.store.account(id);
  if (account.ended) throw new SignedOut(`${id} is signed out: ${account.ended}; ${again(id)}`);
  if (!usable(account)) {
    if (!account.renews) throw end(d, account, 'its sign-in has ended and this platform gives no way to renew it');
    // One process renews; another that comes meanwhile waits and reads what it kept.
    const mine = randomUUID();
    for (let i = 0; !d.store.takeAccount(id, mine, d.now()); i++) { if (i > 40) throw new Error(`${id} is being renewed by another process; try again in a minute`); await new Promise((r) => setTimeout(r, 250)); }
    try {
      account = d.store.account(id);
      if (!usable(account)) {
        const old = readTokens(d, id);
        if (!old?.refresh) throw end(d, account, 'its tokens are not in this computer\'s secret store');
        const app = appFor(d, platformOf(id));
        let g;
        try { g = await renew(d.fetch ?? fetch, platformOf(id), app, { refresh: old.refresh, ...(account.refreshUntil ? { refreshUntil: account.refreshUntil } : {}) }, d.now()); } catch (e) {
          // Only a refusal of the token itself ends it; a platform that is down, or a wrong app secret, does not.
          if (e instanceof PlatformError && (e.status === 400 || e.status === 401) && e.code !== 'invalid_client') throw end(d, account, e.message);
          throw e;
        }
        secretsOf(d).set(secretName(d, id), JSON.stringify({ ...old, access: g.access, refresh: g.refresh } satisfies Tokens));
        account = d.store.changeAccount(id, ({ expiresAt: _, ...a }) => ({ ...a, ...(g.expiresAt ? { expiresAt: g.expiresAt } : {}), ...(g.refreshUntil ? { refreshUntil: g.refreshUntil } : {}) }));
      }
    } finally { d.store.releaseAccount(id, mine); }
  }
  const t = readTokens(d, id);
  if (!t) throw end(d, account, 'its tokens are not in this computer\'s secret store');
  return t.access;
}
/** The account needs a person before anything can be published to it. */
export class SignedOut extends NeedsPerson {}
/** Keeps that a sign-in ended, tells the Inbox once, and gives the error to throw. */
export function end(d: AccountDesk, a: Account, why: string): SignedOut {
  if (!d.store.account(a.id).ended) {
    d.store.changeAccount(a.id, (x) => ({ ...x, ended: why.slice(0, 200) }));
    addNote(new RoleStore(d.root, d.home), POST_ROLE, `${a.id} is signed out`, [`${why}. Nothing is published to it until someone does this: ${again(a.id)}`, ...waiting(d, a.id)], d.now());
  }
  return new SignedOut(`${a.id} is signed out: ${why}; ${again(a.id)}`);
}
const waiting = (d: AccountDesk, id: string): string[] => d.store.plans().filter((p) => p.accounts.includes(id as AccountId)).map((p) => `${p.id} posts there: ${p.topic}${p.owner ? `, owned by ${p.owner}` : ''}`);

/** Says a week ahead, once, that a sign-in no renewal can lengthen is about to end. Returns the accounts it named. */
export function reportEnding(d: AccountDesk): string[] {
  return d.store.accounts().flatMap((a) => {
    const until = a.renews ? a.refreshUntil : a.expiresAt;
    if (a.ended || until === undefined || until - d.now() > WEEK || a.toldFor === until) return [];
    d.store.changeAccount(a.id, (x) => ({ ...x, toldFor: until }));
    addNote(new RoleStore(d.root, d.home), POST_ROLE, `The sign-in for ${a.id} ends soon`, [`It ends on ${new Date(until).toISOString().slice(0, 10)}. To keep posting there, ${again(a.id)}`, ...waiting(d, a.id)], d.now());
    return [a.id];
  });
}

/** Forgets an account here, and takes the sign-in back at the platform where there is a way to. */
export async function disconnect(d: AccountDesk, id: string, who?: Who): Promise<{ revoked: boolean; why?: string }> {
  mayAnswer(d.root, undefined, who);
  const a = d.store.account(id), t = readTokens(d, id);
  let revoked = false, why: string | undefined;
  try { revoked = t !== undefined && (await revoke(d.fetch ?? fetch, platformOf(a.id), appFor(d, platformOf(a.id)), t)); } catch (e) { why = (e as Error).message; }
  secretsOf(d).delete(secretName(d, id));
  d.store.removeAccount(id);
  return { revoked, ...(why ? { why } : {}) };
}
