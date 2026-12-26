/**
 * The chat services a company connected with its own app or bot, and how each takes a message to one person. Used to ask
 * for a post's approval (post-approval.ts) and for messages between people (src/core/messages). `.onecrew/chat.json`
 * names the environment variable, or the name in the secret store, that holds each secret, never the secret.
 */
import { existsSync, readFileSync } from 'node:fs';
import { CHANNELS, type Channel } from '../company/people.ts';
import { writeJsonAtomic } from '../state.ts';
import { slackText } from './channels.ts';
import { GRAPH_VERSION } from './chat.ts';
import { redact } from './sync-io.ts';
import { companyFile } from '../company/home.ts';

export const DISCORD_REPLY = 'onecrew_reply';
/** The button under a message; pressing it asks for the person's words. */
export const DISCORD_BUTTON = [{ type: 1, components: [{ type: 2, style: 2, label: 'Reply', custom_id: DISCORD_REPLY }] }];

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export const SECRET_ENV = /^[A-Z][A-Z0-9_]{2,60}$/;

/** How a service is reached; `secretEnv` names where its secret is. */
export interface ChatService {
  secretEnv: string;
  /** Teams: the bot's app id and the company's tenant. */
  appId?: string;
  tenantId?: string;
  /** WhatsApp: the company number's id in Meta, and the approved template that asks someone to write first about a post. */
  phoneId?: string;
  template?: string;
  lang?: string;
}
type Field = Exclude<keyof ChatService, 'secretEnv'>;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SHAPE: Record<Field, RegExp> = { appId: UUID, tenantId: UUID, phoneId: /^\d{5,20}$/, template: /^[a-z0-9_]{1,512}$/, lang: /^[a-z]{2,3}(_[A-Z]{2})?$/ };
/** What each service must have besides its secret, and what it may have. */
const FIELDS: Record<Channel, { needs: Field[]; may: Field[] }> = {
  slack: { needs: [], may: [] }, telegram: { needs: [], may: [] }, discord: { needs: [], may: [] },
  teams: { needs: ['appId', 'tenantId'], may: [] }, whatsapp: { needs: ['phoneId'], may: ['template', 'lang'] },
};
export type ChatServices = Partial<Record<Channel, ChatService>>;

export const servicesFile = (root: string): string => companyFile(root, '.onecrew', 'chat.json');

function problems(services: unknown): string[] {
  if (typeof services !== 'object' || services === null || Array.isArray(services)) return ['services names chat services'];
  return Object.entries(services).flatMap(([ch, raw]) => {
    const f = FIELDS[ch as Channel] as (typeof FIELDS)[Channel] | undefined, v = (raw ?? {}) as Record<string, unknown>;
    if (!f) return [`${ch} is not one of ${CHANNELS.join(', ')}`];
    return [
      ...(typeof v.secretEnv === 'string' && SECRET_ENV.test(v.secretEnv) ? [] : [`${ch}.secretEnv is the name the secret is kept under, never the secret itself`]),
      ...Object.keys(v).filter((k) => k !== 'secretEnv' && ![...f.needs, ...f.may].includes(k as Field)).map((k) => `${ch}.${k} is not known`),
      ...[...f.needs, ...f.may.filter((k) => v[k] !== undefined)].filter((k) => !SHAPE[k].test(String(v[k] ?? ''))).map((k) => `${ch}.${k} is missing or not in its form`),
    ];
  });
}

export function chatServices(root: string): ChatServices {
  if (!existsSync(servicesFile(root))) return {};
  let raw: { version?: unknown; services?: unknown };
  try { raw = JSON.parse(readFileSync(servicesFile(root), 'utf8')) as typeof raw; } catch (e) { throw new Error(`refused: .onecrew/chat.json is not valid JSON: ${(e as Error).message}`); }
  const wrong = [...(raw.version === 1 ? [] : ['version must be 1']), ...problems(raw.services ?? {})];
  if (wrong.length) throw new Error(`refused: .onecrew/chat.json: ${wrong.join('; ')}`);
  return (raw.services ?? {}) as ChatServices;
}
/** Connects a service, or forgets it when there is nothing to keep. */
export function setChatService(root: string, ch: Channel, service: ChatService | undefined): void {
  const { [ch]: _, ...rest } = chatServices(root);
  const services = service ? { ...rest, [ch]: service } : rest;
  const wrong = problems(services);
  if (wrong.length) throw new Error(`refused: ${wrong.join('; ')}`);
  writeJsonAtomic(servicesFile(root), { version: 1, services });
}

// ---- calling a service ---------------------------------------------------------------------------------------------

export interface To { to: string; service: ChatService; secret: string; fetch: Fetch }
export const SLACK_API = 'https://slack.com/api';
export const TELEGRAM_API = 'https://api.telegram.org';
export const DISCORD_API = 'https://discord.com/api/v10';
/** Where Teams takes a message to someone the bot has not talked to yet. */
export const TEAMS_API = 'https://smba.trafficmanager.net/teams';

/** A service's answer, or an error that says what it said and never holds the secret. */
export async function answered(service: string, res: Response, secret: string): Promise<Record<string, unknown>> {
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* said below */ }
  // Slack gives a word, Telegram a description, Discord a message, Microsoft and Meta an object with a message.
  const err = body.error_description ?? body.description ?? (typeof body.error === 'object' && body.error ? (body.error as { message?: string }).message : body.error) ?? (res.ok ? undefined : body.message);
  if (!res.ok || body.ok === false) throw new Error(redact(`${service} answered ${res.status}${err ? `: ${String(err).slice(0, 200)}` : ''}`, secret));
  return body;
}
const json = (secret: string, body: unknown, scheme = 'Bearer'): RequestInit => ({ method: 'POST', headers: { authorization: `${scheme} ${secret}`, 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) });

/** Teams shows text as Markdown; it is shown as written, so nothing in it becomes a link or a heading. */
export const asWritten = (text: string): string => text.replace(/([\\`*_[\]#>~-])/g, '\\$1').replace(/\n/g, '\n\n');

/** One activity in the bot's own chat with a person. Asking again for that chat gives the same one. */
export async function teamsActivity({ to, service, secret, fetch }: To, activity: Record<string, unknown>): Promise<void> {
  const token = String((await answered('Microsoft', await fetch(`https://login.microsoftonline.com/${service.tenantId}/oauth2/v2.0/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'client_credentials', client_id: service.appId!, client_secret: secret, scope: 'https://api.botframework.com/.default' }) }), secret)).access_token);
  const call = async (path: string, body: unknown): Promise<Record<string, unknown>> => answered('Teams', await fetch(`${TEAMS_API}/v3/conversations${path}`, json(token, body)), token);
  const chat = await call('', { bot: { id: `28:${service.appId}` }, isGroup: false, members: [{ id: to }], tenantId: service.tenantId, channelData: { tenant: { id: service.tenantId } } });
  await call(`/${encodeURIComponent(String(chat.id))}/activities`, { type: 'message', ...activity });
}

export const whatsappCall = async ({ service, secret, fetch }: Omit<To, 'to'>, path: string, body: unknown): Promise<Record<string, unknown>> => answered('WhatsApp', await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${service.phoneId}/${path}`,
  body instanceof FormData ? { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body } : json(secret, body)), secret);

/** Plain words to one person, shown as written: no mention, link preview or formatting comes out of them. */
export const TELL: Record<Channel, (s: To, text: string) => Promise<void>> = {
  async slack({ to, secret, fetch }, text) { await answered('Slack', await fetch(`${SLACK_API}/chat.postMessage`, json(secret, { channel: to, text: slackText(text), unfurl_links: false, unfurl_media: false })), secret); },
  async telegram({ to, secret, fetch }, text) { await answered('Telegram', await fetch(`${TELEGRAM_API}/bot${secret}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: to, text, link_preview_options: { is_disabled: true } }) }), secret); },
  teams: (s, text) => teamsActivity(s, { text: asWritten(text), textFormat: 'markdown' }),
  async whatsapp(s, text) { await whatsappCall(s, 'messages', { messaging_product: 'whatsapp', recipient_type: 'individual', to: s.to.replace(/^\+/, ''), type: 'text', text: { preview_url: false, body: text } }); },
  async discord({ to, secret, fetch }, text) {
    const call = async (path: string, body: unknown): Promise<Record<string, unknown>> => answered('Discord', await fetch(`${DISCORD_API}${path}`, json(secret, body, 'Bot')), secret);
    const chat = await call('/users/@me/channels', { recipient_id: to });
    // A button works only where the app has an address for answers, which a company server sets.
    const app = await answered('Discord', await fetch(`${DISCORD_API}/applications/@me`, { method: 'GET', headers: { authorization: `Bot ${secret}` } }), secret).catch(() => ({} as Record<string, unknown>));
    // 4 keeps link previews out.
    await call(`/channels/${String(chat.id)}/messages`, { content: text, flags: 4, allowed_mentions: { parse: [] }, ...(app.interactions_endpoint_url ? { components: DISCORD_BUTTON } : {}) });
  },
};
/** The longest text each service takes in one message. */
export const LONGEST: Record<Channel, number> = { slack: 4000, telegram: 4096, teams: 20_000, whatsapp: 4096, discord: 2000 };
