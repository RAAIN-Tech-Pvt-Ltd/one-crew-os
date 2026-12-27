/**
 * Google Drive and Slack for the whole company, connected by signing in on their own pages. Both want the
 * company to register its app once; its id and secret are kept here, so connecting again later is one press.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { employees, setContact } from '../company/people.ts';
import { allowSlack, slackAllowed } from '../connectors/cli.ts';
import { SCOPES as SLACK_SCOPES } from '../connectors/slack.ts';
import { chatServices, setChatService } from '../delivery/services.ts';
import type { DriveApi } from '../drive/api.ts';
import { FOLDER } from '../drive/api.ts';
import { setUp } from '../drive/company-drive.ts';
import { GoogleDrive, SCOPE, type OAuthKey } from '../drive/google.ts';
import { structureOf } from '../drive/grants.ts';
import { readConfig, writeConfig } from '../drive/layout.ts';
import { httpFetch, type Http } from '../hub/signin.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { SECRETS_KEY, secretStore } from '../storage/vault.ts';
import { folderId, keepDriveKey } from './drive-key.ts';

export type Service = 'google' | 'slack';
export interface OrgApp { clientId: string; clientSecret: string }
const file = (home: string): string => join(home, 'host', 'org-apps.json');
const apps = (home: string): Partial<Record<Service, OrgApp>> => readRecord(file(home), {});
export const orgApp = (home: string, s: Service): OrgApp | undefined => apps(home)[s];

export function keepApp(home: string, s: Service, clientId: unknown, clientSecret: unknown): OrgApp {
  const had = orgApp(home, s), id = String(clientId ?? '').trim() || had?.clientId || '', secret = String(clientSecret ?? '').trim() || (id === had?.clientId ? had.clientSecret : '');
  if (s === 'google' && !/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) throw new Error('that is not a Google client ID: it ends in .apps.googleusercontent.com');
  if (s === 'slack' && !/^\d+\.\d+$/.test(id)) throw new Error('that is not a Slack Client ID: it is two numbers with a dot between them, under Basic Information');
  if (!/^[\w-]{16,100}$/.test(secret)) throw new Error('the client secret is missing or cut off: copy all of it');
  const app = { clientId: id, clientSecret: secret };
  writeJsonAtomic(file(home), { ...apps(home), [s]: app }, 0o600);
  return app;
}

/** A server has no keychain, so it keeps its secrets encrypted under a key of its own, made once. */
export function useServerSecrets(home: string, env: NodeJS.ProcessEnv = process.env): void {
  if (env[SECRETS_KEY]) return;
  const at = join(home, 'host', 'secrets-key');
  if (!existsSync(at)) { mkdirSync(join(home, 'host'), { recursive: true, mode: 0o700 }); writeFileSync(at, `${randomBytes(32).toString('base64')}\n`, { mode: 0o600 }); }
  env[SECRETS_KEY] = readFileSync(at, 'utf8').trim();
}

const FORM = { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' };
const post = async (http: Http, url: string, body: Record<string, string>): Promise<Record<string, unknown>> => (await (await http(url, { method: 'POST', headers: FORM, body: new URLSearchParams(body).toString() })).json()) as Record<string, unknown>;

// ---- Google ---------------------------------------------------------------------------------------------------------

export const googleAt = (a: OrgApp, origin: string, state: string): string => `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: a.clientId, redirect_uri: `${origin}/connect/google`, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', state }).toString()}`;

export async function takeGoogle(root: string, home: string, origin: string, code: string, folder: string, http: Http = httpFetch, make: (k: OAuthKey) => DriveApi & { email?: () => Promise<string> } = (k) => new GoogleDrive(k), by?: string): Promise<string> {
  const a = orgApp(home, 'google');
  if (!a) throw new Error('the Google client is not set');
  const b = await post(http, 'https://oauth2.googleapis.com/token', { client_id: a.clientId, client_secret: a.clientSecret, code, grant_type: 'authorization_code', redirect_uri: `${origin}/connect/google` });
  if (typeof b.refresh_token !== 'string') throw new Error(`Google did not finish the sign-in: ${String(b.error_description ?? b.error ?? 'it gave no lasting access; try again')}`);
  // Google lets a person untick a permission on its page.
  if (!String(b.scope ?? '').split(' ').includes(SCOPE)) throw new Error('Google Drive was not ticked on Google\'s page: connect again and allow it');
  const key: OAuthKey = { type: 'oauth', client_id: a.clientId, client_secret: a.clientSecret, refresh_token: b.refresh_token, account: '' }, api = make(key);
  key.account = (await api.email?.()) ?? '';
  const c = readConfig(root), layout = structureOf(root, c);
  const top = folder ? folderId(folder) : c.root && (await api.file(c.root)) ? c.root : (await api.create('root', 'OneCrew OS', FOLDER)).id;
  if (!(await api.file(top))) throw new Error(`${key.account} cannot open that folder: share it with them as an editor, or leave the address empty and a folder is made`);
  const r = await setUp(api, layout, { ...c, backend: 'google' }, top);
  writeConfig(root, r.config);
  keepDriveKey(home, by ? { ...key, by } : key);
  return `Google Drive is connected as ${key.account}: ${r.made.length} folder${r.made.length === 1 ? '' : 's'} made and ${r.kept.length} already there. Who may open them in Google Drive was not changed.`;
}

/** Tells Google that the access is over. The key is forgotten here either way. */
export async function endGoogle(key: Partial<OAuthKey>, http: Http = httpFetch): Promise<void> {
  if (key.refresh_token) await http('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: FORM, body: new URLSearchParams({ token: key.refresh_token }).toString() }).catch(() => undefined);
}

// ---- Slack ----------------------------------------------------------------------------------------------------------

export const SLACK_SECRET = 'SLACK_BOT_TOKEN';
/** Slack's page for a new app, filled in. */
export function slackAppAt(origin: string, company: string): string {
  const m = {
    display_information: { name: `OneCrew OS ${company}`.slice(0, 35).trim(), description: 'Brings your company\'s channels and messages to OneCrew OS' },
    features: { bot_user: { display_name: 'OneCrew OS', always_online: true } },
    oauth_config: { redirect_urls: [`${origin}/connect/slack`], scopes: { bot: SLACK_SCOPES } },
    settings: { org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false },
  };
  return `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(m))}`;
}
export const slackAt = (a: OrgApp, origin: string, state: string): string => `https://slack.com/oauth/v2/authorize?${new URLSearchParams({ client_id: a.clientId, scope: SLACK_SCOPES.join(','), redirect_uri: `${origin}/connect/slack`, state }).toString()}`;

export async function takeSlack(root: string, home: string, origin: string, code: string, by: string, http: Http = httpFetch): Promise<string> {
  const a = orgApp(home, 'slack');
  if (!a) throw new Error('the Slack app is not set');
  const b = await post(http, 'https://slack.com/api/oauth.v2.access', { client_id: a.clientId, client_secret: a.clientSecret, code, redirect_uri: `${origin}/connect/slack` });
  if (b.ok !== true || typeof b.access_token !== 'string') throw new Error(`Slack did not finish the sign-in: ${String(b.error ?? 'no token')}`);
  const team = String((b.team as { name?: unknown } | undefined)?.name ?? 'Slack');
  secretStore(home).set(SLACK_SECRET, b.access_token);
  allowSlack(root, SLACK_SECRET, by, team);
  if (!chatServices(root).slack) setChatService(root, 'slack', { secretEnv: SLACK_SECRET });
  // Slack names who allowed it, and that is the person signed in here.
  const user = (b.authed_user as { id?: unknown } | undefined)?.id;
  if (typeof user === 'string' && employees(root).some((e) => e.id === by && !e.contact?.slack)) try { setContact(root, by, { slack: user }); } catch { /* their Slack account is someone else's here: it stays as an owner set it */ }
  return `Slack is connected to ${team}. Invite the app to a private channel with /invite to use that one too.`;
}

export const slackState = (root: string): { team?: string; by: string } | undefined => { const s = slackAllowed(root); return s ? { by: s.by, ...(s.team ? { team: s.team } : {}) } : undefined; };

export async function endSlack(root: string, home: string, by: string, http: Http = httpFetch): Promise<string> {
  const secrets = secretStore(home), token = secrets.get(SLACK_SECRET);
  if (token) await http('https://slack.com/api/auth.revoke', { method: 'POST', headers: { ...FORM, authorization: `Bearer ${token}` } }).catch(() => undefined);
  if (token) secrets.delete(SLACK_SECRET);
  allowSlack(root, undefined, by);
  if (chatServices(root).slack?.secretEnv === SLACK_SECRET) setChatService(root, 'slack', undefined);
  return 'Slack is no longer connected.';
}
