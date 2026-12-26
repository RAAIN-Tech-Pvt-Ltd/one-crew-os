/**
 * Connecting Discord, Telegram, WhatsApp and Microsoft Teams with what a person copies once from each service's own page.
 * What is copied is tried at the service before anything is kept, and everything the service lets an app do for itself is
 * done here: finding the number, and setting the address answers come to where the service allows it (Meta does not). Secrets go to the secret store, never to a file of
 * the company or an answer. With no server address (a person's own computer) messages go out and answers do not come back.
 */
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { employees, type Channel } from '../company/people.ts';
import { GRAPH_VERSION, TELEGRAM_TOKEN } from '../delivery/chat.ts';
import { answered, chatServices, DISCORD_API, setChatService, TELEGRAM_API, TELL, type ChatService, type Fetch } from '../delivery/services.ts';
import { CHAT_SECRETS, DISCORD_COMMAND, WHATSAPP_VERIFY } from '../hub/chat.ts';
import { newLink } from '../hub/chat-links.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import type { SecretStore } from '../storage/types.ts';
import { secretNamed, secretStore } from '../storage/vault.ts';

export const CHAT_APPS = ['teams', 'discord', 'whatsapp', 'telegram'] as const;
export type ChatApp = (typeof CHAT_APPS)[number];
export const isChatApp = (v: unknown): v is ChatApp => (CHAT_APPS as readonly unknown[]).includes(v);
const NAME: Record<ChatApp, string> = { teams: 'Microsoft Teams', discord: 'Discord', whatsapp: 'WhatsApp', telegram: 'Telegram' };
const SECRET: Record<ChatApp, string> = { teams: 'TEAMS_BOT_SECRET', discord: 'DISCORD_BOT_TOKEN', whatsapp: 'WHATSAPP_TOKEN', telegram: 'TELEGRAM_BOT_TOKEN' };
/** What the hub reads to check that a request came from the service. */
const HOOK: Record<ChatApp, string[]> = { teams: [CHAT_SECRETS.teams], discord: [CHAT_SECRETS.discord], whatsapp: [CHAT_SECRETS.whatsapp, WHATSAPP_VERIFY], telegram: [CHAT_SECRETS.telegram] };

export interface ChatAppsDesk { root: string; home: string; /** The company server's own address, where answers come. */ origin?: string; fetch?: Fetch; secrets?: SecretStore; env?: NodeJS.ProcessEnv }
/** What is known about a connected app and is no secret. */
interface About { name: string; link?: string; answers?: boolean; note?: string; /** What a person still pastes at the service, so that answers come back. */ paste?: { address: string; word: string } }
const file = (home: string): string => join(home, 'host', 'chat-apps.json');
const about = (home: string): Partial<Record<ChatApp, About>> => readRecord(file(home), {});
const remember = (home: string, app: ChatApp, a: About | undefined): void => { const { [app]: _, ...rest } = about(home); writeJsonAtomic(file(home), a ? { ...rest, [app]: a } : rest, 0o600); };
const secretsOf = (d: ChatAppsDesk): SecretStore => d.secrets ?? secretStore(d.home, d.env);
const word = (v: unknown): string => String(v ?? '').trim();

export interface ChatAppState { app: ChatApp; name: string; connected: boolean; as?: string; link?: string; answers: boolean; note?: string; paste?: { address: string; word: string } }
export function chatAppStates(d: Pick<ChatAppsDesk, 'root' | 'home'>): ChatAppState[] {
  const on = chatServices(d.root), known = about(d.home);
  return CHAT_APPS.map((app) => { const a = on[app] ? known[app] : undefined; return { app, name: NAME[app], connected: on[app] !== undefined, answers: a?.answers === true, ...(a ? { as: a.name } : {}), ...(a?.link ? { link: a.link } : {}), ...(a?.note ? { note: a.note } : {}), ...(a?.paste ? { paste: a.paste } : {}) }; });
}

/** The hub's environment with the secrets kept here added, so an app connected on the page is heard without a restart. */
export function hookEnv(home: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const secrets = secretStore(home, env), out = { ...env };
  for (const n of Object.values(HOOK).flat()) if (!out[n]) { const v = secrets.get(n); if (v) out[n] = v; }
  return out;
}

interface Tried { service: Omit<ChatService, 'secretEnv'>; secret: string; hook: Record<string, string | undefined>; about: About; /** Done once the hub knows the secrets, because the service may call back at once. */ after?: () => Promise<void> }
type Connect = (d: ChatAppsDesk, b: Record<string, unknown>, call: Fetch) => Promise<Tried>;
const get = (secret: string, scheme = 'Bearer'): RequestInit => ({ method: 'GET', headers: { authorization: `${scheme} ${secret}` } });
const form = (body: Record<string, string>, secret?: string): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(secret ? { authorization: `Bearer ${secret}` } : {}) }, body: new URLSearchParams(body).toString() });
const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);

const discord: Connect = async (d, b, call) => {
  const token = word(b.token);
  if (!/^[\w-]{20,40}\.[\w-]{4,10}\.[\w-]{25,60}$/.test(token)) throw new Error('that is not a Discord bot token: open your app\'s Bot page, press Reset Token and copy all of it');
  const app = await answered('Discord', await call(`${DISCORD_API}/applications/@me`, get(token, 'Bot')), token), id = word(app.id), key = word(app.verify_key);
  if (!/^\d{15,21}$/.test(id)) throw new Error('Discord did not say which app the token belongs to');
  // No permission is asked for: a bot needs only to share a server with someone to write to them.
  const answers = d.origin !== undefined && /^[0-9a-f]{64}$/i.test(key);
  const set = async (method: string, path: string, body: object): Promise<void> => { await answered('Discord', await call(`${DISCORD_API}/applications/${path}`, { method, headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }), token); };
  return {
    service: {}, secret: token, hook: answers ? { [CHAT_SECRETS.discord]: key } : {},
    about: { name: word(app.name) || 'your bot', link: `https://discord.com/oauth2/authorize?client_id=${id}&scope=bot%20applications.commands&permissions=0`, answers },
    // Discord calls the address while it is being set, and refuses one that does not check who calls.
    ...(answers ? { after: async () => { await set('PATCH', '@me', { interactions_endpoint_url: `${d.origin}/hooks/discord` }); await set('POST', `${id}/commands`, DISCORD_COMMAND); } } : {}),
  };
};

const telegram: Connect = async (d, b, call) => {
  const token = word(b.token);
  if (!TELEGRAM_TOKEN.test(token)) throw new Error('that is not a Telegram bot token: BotFather gives it as digits, a colon and letters');
  const ask = async (method: string, body: object): Promise<Record<string, unknown>> => answered('Telegram', await call(`${TELEGRAM_API}/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), token);
  const me = ((await ask('getMe', {})).result ?? {}) as { username?: unknown }, name = word(me.username);
  const secret = randomBytes(32).toString('base64url');
  return {
    service: {}, secret: token, hook: d.origin ? { [CHAT_SECRETS.telegram]: secret } : {},
    about: { name: `@${name}`, answers: d.origin !== undefined, ...(/^\w+$/.test(name) ? { link: `https://t.me/${name}` } : {}) },
    ...(d.origin ? { after: async () => { await ask('setWebhook', { url: `${d.origin}/hooks/telegram`, secret_token: secret, allowed_updates: ['callback_query', 'message'] }); } } : {}),
  };
};

const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
const whatsapp: Connect = async (d, b, call) => {
  const appId = word(b.appId), appSecret = word(b.appSecret), token = word(b.token);
  if (!/^\d{8,20}$/.test(appId)) throw new Error('the App ID is a number: it is at the top of your app\'s page at Meta');
  if (!/^[0-9a-f]{32}$/i.test(appSecret)) throw new Error('the App secret is 32 letters and digits, under App settings, Basic');
  if (!/^[\w-]{40,600}$/.test(token)) throw new Error('the access token is missing or cut off: copy all of it');
  const asApp = `${appId}|${appSecret}`;
  const seen = ((await answered('Meta', await call(`${GRAPH}/debug_token?${new URLSearchParams({ input_token: token }).toString()}`, get(asApp)), asApp)).data ?? {}) as Record<string, unknown>;
  if (seen.is_valid !== true) throw new Error('Meta says that access token is not valid any more: make a new one');
  if (word(seen.app_id) !== appId) throw new Error('that access token belongs to another app: make it for this one');
  const accounts = [...new Set(rows(seen.granular_scopes).filter((s) => String(s.scope).startsWith('whatsapp_business_')).flatMap((s) => (Array.isArray(s.target_ids) ? s.target_ids.map(String) : [])))];
  const account = word(b.account), looked = account ? [account] : accounts;
  if (!looked.length || looked.some((a) => !/^\d{5,20}$/.test(a))) throw new Error('Meta did not say which WhatsApp account the token is for: fill in the WhatsApp Business Account ID, on the API Setup page');
  const numbers: { id: string; shown: string; account: string }[] = [];
  for (const a of looked) for (const n of rows((await answered('Meta', await call(`${GRAPH}/${a}/phone_numbers`, get(token)), token)).data)) numbers.push({ id: word(n.id), shown: word(n.display_phone_number), account: a });
  const digits = (s: string): string => s.replace(/\D/g, ''), wanted = digits(word(b.number)), fits = wanted ? numbers.filter((n) => digits(n.shown) === wanted) : numbers;
  if (fits.length !== 1) throw new Error(!numbers.length ? 'that WhatsApp account has no phone number yet: add one on the API Setup page' : `say which number to send from: ${numbers.map((n) => n.shown).join(', ')}`);
  const n = fits[0]!, verify = randomBytes(24).toString('base64url'), ends = Number(seen.expires_at ?? 0);
  return {
    service: { phoneId: n.id }, secret: token, hook: d.origin ? { [CHAT_SECRETS.whatsapp]: appSecret, [WHATSAPP_VERIFY]: verify } : {},
    about: { name: n.shown, ...(d.origin ? { paste: { address: `${d.origin}/hooks/whatsapp`, word: verify } } : {}), ...(ends > 0 ? { note: `Its access token ends on ${new Date(ends * 1000).toISOString().slice(0, 10)}. A system user's token does not end.` } : {}) },
    ...(d.origin ? { after: async () => {
      await answered('Meta', await call(`${GRAPH}/${n.account}/subscribed_apps`, form({}, token)), token);
    } } : {}),
  };
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const teams: Connect = async (d, b, call) => {
  const appId = word(b.appId).toLowerCase(), tenantId = word(b.tenantId).toLowerCase(), secret = word(b.secret);
  if (!UUID.test(appId)) throw new Error('the Microsoft App ID is missing or not in its form: it is on the bot\'s Configuration page');
  if (!UUID.test(tenantId)) throw new Error('the App Tenant ID is missing or not in its form: it is on the bot\'s Configuration page');
  if (secret.length < 20 || UUID.test(secret)) throw new Error('copy the client secret\'s Value, not its Secret ID');
  await answered('Microsoft', await call(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, form({ grant_type: 'client_credentials', client_id: appId, client_secret: secret, scope: 'https://api.botframework.com/.default' })), secret);
  return { service: { appId, tenantId }, secret, hook: d.origin ? { [CHAT_SECRETS.teams]: appId } : {}, about: { name: 'your company\'s bot', answers: d.origin !== undefined } };
};

const CONNECT: Record<ChatApp, Connect> = { teams, discord, whatsapp, telegram };

export async function connectChatApp(d: ChatAppsDesk, app: ChatApp, b: Record<string, unknown>): Promise<string> {
  const call = d.fetch ?? fetch, t = await CONNECT[app](d, b, call), secrets = secretsOf(d);
  // What is set in the environment wins when a message is sent, so a kept secret would never be used.
  const set = (d.env ?? process.env)[SECRET[app]]?.trim();
  if (set && set !== t.secret) throw new Error(`${SECRET[app]} is set in the environment here, and that one is used: remove it there first`);
  const names = [SECRET[app], ...HOOK[app]], before = names.map((n) => [n, secrets.get(n)] as const);
  const put = (n: string, v: string | undefined): void => { if (v) secrets.set(n, v); else if (secrets.get(n)) secrets.delete(n); };
  const wanted: Record<string, string | undefined> = { [SECRET[app]]: t.secret, ...t.hook };
  for (const n of names) put(n, wanted[n]);
  // A service that refuses the address leaves everything as it was.
  try { await t.after?.(); setChatService(d.root, app, { secretEnv: SECRET[app], ...t.service }); } catch (e) { for (const [n, v] of before) put(n, v); throw e; }
  remember(d.home, app, t.about);
  return `${NAME[app]} is connected as ${t.about.name}.${app === 'discord' ? ' Press Add to your server next, so it can write to the people in it.' : app === 'teams' ? ' Download the Teams app next and add it in Teams.' : t.about.paste ? ' To get answers back, set the webhook at Meta next, as the page shows.' : ''}`;
}

export interface MyLink { app: ChatApp; name: string; linked: boolean }
/** The connected apps a person can link themselves in: those whose bot hears them here. */
export function myLinks(d: Pick<ChatAppsDesk, 'root' | 'home' | 'origin'>, who: string): MyLink[] {
  const mine = employees(d.root).find((e) => e.id === who)?.contact ?? {};
  return d.origin ? chatAppStates(d).filter((a) => a.connected && (a.answers || a.paste)).map((a) => ({ app: a.app, name: a.name, linked: mine[a.app] !== undefined })) : [];
}
/** A code for the person, and where to send it with one press or two. */
export function linkMe(d: Pick<ChatAppsDesk, 'root' | 'home' | 'origin'>, app: ChatApp, who: string, now: number): { said: string; code: string; url?: string } {
  if (!myLinks(d, who).some((l) => l.app === app)) throw new Error(`${NAME[app]} is not connected here`);
  const code = newLink(d.home, who, app, now), a = chatAppStates(d).find((x) => x.app === app)!;
  if (app === 'telegram' && a.link) return { code, url: `${a.link}?start=${code}`, said: 'Telegram opens the bot. Press Start there.' };
  if (app === 'whatsapp') return { code, url: `https://wa.me/${(a.as ?? '').replace(/\D/g, '')}?text=${code}`, said: 'WhatsApp opens with the code written. Press Send there.' };
  if (app === 'teams') return { code, url: `https://teams.microsoft.com/l/chat/0/0?users=28:${chatServices(d.root).teams!.appId!}&message=${code}`, said: 'Teams opens the bot with the code written. Press Send there.' };
  return { code: `/onecrew code:${code}`, said: 'In your company\'s Discord server, paste this into any channel and press Enter. Only you see the answer.' };
}

export async function disconnectChatApp(d: ChatAppsDesk, app: ChatApp): Promise<string> {
  const secrets = secretsOf(d), token = secrets.get(SECRET[app]);
  // The bot stays at the service; it only stops calling here.
  if (app === 'telegram' && token && d.origin) await (d.fetch ?? fetch)(`${TELEGRAM_API}/bot${token}/deleteWebhook`, { method: 'POST' }).catch(() => undefined);
  if (app === 'discord' && token && d.origin) await (d.fetch ?? fetch)(`${DISCORD_API}/applications/@me`, { method: 'PATCH', headers: { authorization: `Bot ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ interactions_endpoint_url: null }) }).catch(() => undefined);
  for (const n of [SECRET[app], ...HOOK[app]]) if (secrets.get(n)) secrets.delete(n);
  setChatService(d.root, app, undefined);
  remember(d.home, app, undefined);
  return `${NAME[app]} is no longer connected.`;
}

/** One line to the person who asks, so that they see it works. */
export async function testChat(d: ChatAppsDesk, ch: Channel, who: string): Promise<string> {
  const service = chatServices(d.root)[ch], to = employees(d.root).find((e) => e.id === who)?.contact?.[ch];
  if (!service) throw new Error(`${ch} is not connected`);
  if (!to) throw new Error('your own account there is not known yet: fill it in under People in chat apps');
  const secret = secretNamed(service.secretEnv, d.env ?? process.env, () => secretsOf(d));
  if (!secret) throw new Error(`the secret ${service.secretEnv} is missing: connect it again`);
  await TELL[ch]({ to, service, secret, fetch: d.fetch ?? fetch }, 'OneCrew OS is connected. This is a test message.');
  return 'Sent. Look for it in the app.';
}

// ---- the Teams app -------------------------------------------------------------------------------------------------

/** Files as they are, one after the other, in the zip form Teams takes. */
function zip(files: [string, Buffer][]): Buffer {
  const parts: Buffer[] = [], list: Buffer[] = [];
  let at = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name), h = Buffer.alloc(26);
    // Version 2.0, stored, 1 January 1980.
    h.writeUInt16LE(20, 0); h.writeUInt16LE(0x21, 8); h.writeUInt32LE(crc32(data), 10); h.writeUInt32LE(data.length, 14); h.writeUInt32LE(data.length, 18); h.writeUInt16LE(n.length, 22);
    const local = Buffer.concat([Buffer.from('PK\x03\x04'), h, n, data]), end = Buffer.alloc(14);
    end.writeUInt32LE(at, 10);
    list.push(Buffer.concat([Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), h, end, n]));
    parts.push(local);
    at += local.length;
  }
  const dir = Buffer.concat(list), tail = Buffer.alloc(18);
  tail.writeUInt16LE(files.length, 4); tail.writeUInt16LE(files.length, 6); tail.writeUInt32LE(dir.length, 8); tail.writeUInt32LE(at, 12);
  return Buffer.concat([...parts, dir, Buffer.from('PK\x05\x06'), tail]);
}
/** A square picture whose pixels `paint` gives as red, green, blue and how solid. */
function png(size: number, paint: (x: number, y: number) => [number, number, number, number]): Buffer {
  const raw = Buffer.concat(Array.from({ length: size }, (_, y) => Buffer.from([0, ...Array.from({ length: size }, (__, x) => paint(x, y)).flat()])));
  const chunk = (type: string, data: Buffer): Buffer => { const body = Buffer.concat([Buffer.from(type), data]), len = Buffer.alloc(4), crc = Buffer.alloc(4); len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** The app a Teams administrator uploads, holding the company's bot; undefined until Teams is connected. */
export function teamsPackage(root: string, origin: string, company: string): Buffer | undefined {
  const appId = chatServices(root).teams?.appId;
  if (!appId) return undefined;
  const manifest = {
    $schema: 'https://developer.microsoft.com/json-schemas/teams/v1.17/MicrosoftTeams.schema.json', manifestVersion: '1.17', version: '1.0.0', id: appId,
    developer: { name: company.slice(0, 32) || 'OneCrew OS', websiteUrl: origin, privacyUrl: origin, termsOfUseUrl: origin },
    name: { short: 'OneCrew OS', full: `OneCrew OS ${company}`.trim().slice(0, 100) },
    description: { short: 'Messages and approvals from OneCrew OS', full: 'Messages about your company\'s work, and posts that wait for your approval, from your company\'s own OneCrew OS server.' },
    icons: { color: 'color.png', outline: 'outline.png' }, accentColor: '#4F46E5',
    bots: [{ botId: appId, scopes: ['personal'], supportsFiles: false, isNotificationOnly: false }],
    validDomains: [new URL(origin).hostname],
  };
  const ring = (size: number, x: number, y: number): boolean => { const r = Math.hypot(x - (size - 1) / 2, y - (size - 1) / 2) / size; return r < 0.36 && r > 0.22; };
  return zip([
    ['manifest.json', Buffer.from(JSON.stringify(manifest, null, 2))],
    ['color.png', png(192, (x, y) => (ring(192, x, y) ? [255, 255, 255, 255] : [79, 70, 229, 255]))],
    ['outline.png', png(32, (x, y) => (ring(32, x, y) ? [255, 255, 255, 255] : [255, 255, 255, 0]))],
  ]);
}
