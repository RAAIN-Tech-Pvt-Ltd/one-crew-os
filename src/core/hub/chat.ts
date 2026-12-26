/**
 * What chat services send to the hub when a person presses a button on a post (issues 386 and 387). Each request is
 * checked to come from the service before anything in it is read, and the person is the one the service names, never a
 * name in the text. The secrets are the hub process's own environment; a service whose secret is not set has no address.
 */
import { createHmac, createPublicKey, timingSafeEqual, verify } from 'node:crypto';
import { DISCORD_REPLY } from '../delivery/services.ts';
import { KEY } from './posts.ts';
import type { Http } from './signin.ts';

export type Headers = Record<string, string | string[] | undefined>;
/** A press: who, as the service knows them, on which post, and their words. */
export interface Press { user: string; key: string; action: string; words?: string }
/** Words a person wrote to the company's app or bot, outside any button; `id` is the service's own for that message. */
export interface Words { user: string; words: string; id: string }
/** Where the hub finds each service's secret. */
export const CHAT_SECRETS = { slack: 'ONECREW_SLACK_SIGNING_SECRET', telegram: 'ONECREW_TELEGRAM_WEBHOOK_SECRET', teams: 'ONECREW_TEAMS_APP_ID', whatsapp: 'ONECREW_WHATSAPP_APP_SECRET', discord: 'ONECREW_DISCORD_PUBLIC_KEY' } as const;
/** The word Meta sends once to check the address, chosen by whoever sets the webhook up. */
export const WHATSAPP_VERIFY = 'ONECREW_WHATSAPP_VERIFY_TOKEN';

const one = (h: Headers, name: string): string => { const v = h[name]; return typeof v === 'string' ? v : ''; };
export const same = (a: string, b: string): boolean => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

// ---- Slack ---------------------------------------------------------------------------------------------------------

const FIVE_MINUTES = 300;
/** Slack signs the time and the raw body with the app's signing secret; an old request is refused, so one cannot be played back. */
export function slackSigned(secret: string, h: Headers, raw: string, now: number): boolean {
  const at = one(h, 'x-slack-request-timestamp');
  if (!/^\d{9,11}$/.test(at) || Math.abs(now / 1000 - Number(at)) > FIVE_MINUTES) return false;
  return same(one(h, 'x-slack-signature'), `v0=${createHmac('sha256', secret).update(`v0:${at}:${raw}`).digest('hex')}`);
}
export const SLACK_ACTION = /^post_(approve|change|reject)$/;
export const SLACK_WORDS = 'post_words';

/** The press in a Slack interaction, and where to answer it; null for anything that is not one of our buttons. */
export function slackPress(raw: string): (Press & { reply?: string }) | null {
  let p: Record<string, unknown>;
  try { p = obj(JSON.parse(new URLSearchParams(raw).get('payload') ?? '')); } catch { return null; }
  const action = obj((Array.isArray(p.actions) ? p.actions : [])[0]);
  const m = SLACK_ACTION.exec(text(action.action_id));
  if (p.type !== 'block_actions' || !m || !KEY.test(text(action.value))) return null;
  // The words are in whichever input of the message has our action id.
  const words = Object.values(obj(obj(p.state).values)).map((block) => text(obj(obj(block)[SLACK_WORDS]).value)).find(Boolean);
  const url = text(p.response_url);
  return { user: text(obj(p.user).id), key: text(action.value), action: m[1]!, ...(words ? { words } : {}), ...(/^https:\/\/hooks\.slack\.com\/actions\//.test(url) ? { reply: url } : {}) };
}

/** Slack's own check of the address, answered with the word it sent; undefined for anything else. */
export function slackChallenge(raw: string): string | undefined {
  try { const b = obj(JSON.parse(raw)); return b.type === 'url_verification' ? text(b.challenge).replace(/[^\w.-]/g, '').slice(0, 200) : undefined; } catch { return undefined; }
}
/** What a person wrote to the app in their direct messages with it. A bot's own message is never one. */
export function slackWords(raw: string): Words | null {
  let b: Record<string, unknown>;
  try { b = obj(JSON.parse(raw)); } catch { return null; }
  const e = obj(b.event);
  if (b.type !== 'event_callback' || e.type !== 'message' || e.channel_type !== 'im' || e.subtype || e.bot_id || !text(e.user) || !text(e.text).trim()) return null;
  return { user: text(e.user), words: text(e.text).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'), id: text(b.event_id) };
}

// ---- Telegram ------------------------------------------------------------------------------------------------------

/** Telegram sends back the secret the webhook was set with. */
export const telegramSigned = (secret: string, h: Headers): boolean => same(one(h, 'x-telegram-bot-api-secret-token'), secret);

const ASKED = /\[(change|reject):([A-Za-z0-9_-]{22})\]\s*$/;
/** The question that asks for a person's words; what they reply to it is their answer. */
export const telegramQuestion = (action: string, key: string, topic: string): string => `${action === 'change' ? 'What should change in' : 'Why reject'} "${topic}"? Reply to this message. [${action}:${key}]`;

export type TelegramPress = Press & { chat: string; /** The button press to answer; absent for a written reply. */ callback?: string };
/** A button press, or a reply to our own question; null for anything else. Only a private chat counts, so no group speaks for a person. */
export function telegramPress(raw: string): TelegramPress | null {
  let u: Record<string, unknown>;
  try { u = obj(JSON.parse(raw)); } catch { return null; }
  const cb = obj(u.callback_query);
  if (cb.id) {
    const [action = '', key = ''] = text(cb.data).split(':');
    const chat = obj(obj(cb.message).chat);
    if (!KEY.test(key) || chat.type !== 'private') return null;
    return { user: String(obj(cb.from).id ?? ''), key, action, chat: String(chat.id ?? ''), callback: text(cb.id) };
  }
  const m = obj(u.message), asked = obj(m.reply_to_message), chat = obj(m.chat);
  const q = ASKED.exec(text(asked.text));
  if (!q || obj(asked.from).is_bot !== true || chat.type !== 'private' || !text(m.text).trim()) return null;
  return { user: String(obj(m.from).id ?? ''), key: q[2]!, action: q[1]!, words: text(m.text), chat: String(chat.id ?? '') };
}

/** The words after /start, which a link to the bot carries: `t.me/<bot>?start=<words>`. */
export function telegramStart(raw: string): { user: string; chat: string; words: string } | null {
  let u: Record<string, unknown>;
  try { u = obj(JSON.parse(raw)); } catch { return null; }
  const m = obj(u.message), hit = /^\/start ([\w-]{1,64})$/.exec(text(m.text).trim());
  if (!hit || obj(m.chat).type !== 'private' || obj(m.from).is_bot === true) return null;
  return { user: String(obj(m.from).id ?? ''), chat: String(obj(m.chat).id ?? ''), words: hit[1]! };
}

/** What a person wrote to the bot in their private chat with it; never a command such as /start. */
export function telegramWords(raw: string): Words | null {
  let u: Record<string, unknown>;
  try { u = obj(JSON.parse(raw)); } catch { return null; }
  const m = obj(u.message), words = text(m.text);
  if (obj(m.chat).type !== 'private' || obj(m.from).is_bot === true || !words.trim() || words.startsWith('/')) return null;
  return { user: String(obj(m.from).id ?? ''), words, id: String(u.update_id ?? '') };
}

// ---- Teams ---------------------------------------------------------------------------------------------------------

const BOT_ISSUER = 'https://api.botframework.com';
const BOT_KEYS = 'https://login.botframework.com/v1/.well-known/keys';
type BotKey = NonNullable<Extract<Parameters<typeof createPublicKey>[0], { format: 'jwk' }>>['key'] & { kid?: string; endorsements?: string[] };

/** Microsoft's signing keys, read again every day and when a token names a key that is not among them. */
export class BotKeys {
  private keys: BotKey[] = [];
  private at = -Infinity;
  private readonly http: Http;
  constructor(http: Http) { this.http = http; }
  async find(kid: string, now: number): Promise<BotKey | undefined> {
    const has = (): BotKey | undefined => this.keys.find((k) => k.kid === kid);
    if (now - this.at > 86_400_000 || (!has() && now - this.at > 300_000)) {
      const r = await this.http(BOT_KEYS, { method: 'GET', headers: { accept: 'application/json' } });
      if (r.status !== 200) throw new Error(`Microsoft's signing keys were not read: ${r.status}`);
      this.keys = (((await r.json()) as { keys?: BotKey[] }).keys ?? []);
      this.at = now;
    }
    return has();
  }
}

/** Whether a request to a Teams bot is from Microsoft and meant for this bot, by the token it carries. */
export async function teamsSigned(appId: string, h: Headers, raw: string, keys: BotKeys, now: number): Promise<boolean> {
  const [head = '', claims = '', sig = '', more] = one(h, 'authorization').replace(/^Bearer /, '').split('.');
  if (!sig || more !== undefined) return false;
  let jose: Record<string, unknown>, c: Record<string, unknown>, activity: Record<string, unknown>;
  try { [jose, c] = [head, claims].map((p) => obj(JSON.parse(Buffer.from(p, 'base64url').toString('utf8')))) as [Record<string, unknown>, Record<string, unknown>]; activity = obj(JSON.parse(raw)); } catch { return false; }
  if (jose.alg !== 'RS256' || c.iss !== BOT_ISSUER || c.aud !== appId) return false;
  const seconds = now / 1000;
  if (typeof c.exp !== 'number' || c.exp + FIVE_MINUTES < seconds || (typeof c.nbf === 'number' && c.nbf - FIVE_MINUTES > seconds)) return false;
  if (!text(activity.serviceUrl) || (c.serviceurl ?? c.serviceUrl) !== activity.serviceUrl || activity.channelId !== 'msteams') return false;
  const key = await keys.find(text(jose.kid), now);
  if (!key?.endorsements?.includes('msteams')) return false;
  return verify('RSA-SHA256', Buffer.from(`${head}.${claims}`), createPublicKey({ key, format: 'jwk' }), Buffer.from(sig, 'base64url'));
}
/** The press in a Teams card action; the person is the Entra user Microsoft says pressed it. */
export function teamsPress(raw: string): Press | null {
  const a = obj(JSON.parse(raw)), action = obj(obj(a.value).action), data = obj(action.data), verb = /^post_(approve|change|reject)$/.exec(text(action.verb));
  if (a.type !== 'invoke' || a.name !== 'adaptiveCard/action' || !verb || !KEY.test(text(data.key))) return null;
  return { user: text(obj(a.from).aadObjectId), key: text(data.key), action: verb[1]!, ...(text(data.words) ? { words: text(data.words) } : {}) };
}

/** What a person wrote to the bot in their own chat with it. */
export function teamsWords(raw: string): Words | null {
  const a = obj(JSON.parse(raw)), words = text(a.text).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/[ \t]+/g, ' ').trim();
  if (a.type !== 'message' || obj(a.conversation).conversationType !== 'personal' || !words) return null;
  return { user: text(obj(a.from).aadObjectId), words, id: text(a.id) };
}

// ---- Discord -------------------------------------------------------------------------------------------------------

/** An ed25519 public key as Discord gives it, 32 bytes in hex, in the form node reads. */
const ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
/** Discord signs the time and the raw body with the app's own key. An old request is refused, so one cannot be played back. */
export function discordSigned(publicKey: string, h: Headers, raw: string, now: number): boolean {
  const at = one(h, 'x-signature-timestamp'), sig = one(h, 'x-signature-ed25519');
  if (!/^[0-9a-f]{64}$/i.test(publicKey) || !/^[0-9a-f]{128}$/i.test(sig) || !/^\d{9,11}$/.test(at) || Math.abs(now / 1000 - Number(at)) > FIVE_MINUTES) return false;
  return verify(null, Buffer.from(at + raw), createPublicKey({ key: Buffer.concat([ED25519, Buffer.from(publicKey, 'hex')]), format: 'der', type: 'spki' }), Buffer.from(sig, 'hex'));
}
/** The command a person links themselves with. */
export const DISCORD_COMMAND = { name: 'onecrew', type: 1, description: 'Link yourself to OneCrew OS', options: [{ type: 3, name: 'code', description: 'The code from OneCrew OS', required: true }] };
export type DiscordEvent = { kind: 'ping' | 'ask' } | { kind: 'code' | 'reply'; user: string; words: string; id: string };
export function discordEvent(raw: string): DiscordEvent | null {
  let b: Record<string, unknown>;
  try { b = obj(JSON.parse(raw)); } catch { return null; }
  if (b.type === 1) return { kind: 'ping' };
  const d = obj(b.data), user = text(obj(obj(b.member).user).id) || text(obj(b.user).id), id = text(b.id);
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(obj) : []);
  if (b.type === 3 && d.custom_id === DISCORD_REPLY) return { kind: 'ask' };
  if (!user) return null;
  if (b.type === 2 && d.name === DISCORD_COMMAND.name) return { kind: 'code', user, id, words: text(list(d.options)[0]?.value) };
  if (b.type === 5 && d.custom_id === DISCORD_REPLY) return { kind: 'reply', user, id, words: text(list(d.components).flatMap((r) => list(r.components))[0]?.value) };
  return null;
}

// ---- WhatsApp ------------------------------------------------------------------------------------------------------

/** Meta signs the raw body with the app's secret. */
export const whatsappSigned = (secret: string, h: Headers, raw: string): boolean => same(one(h, 'x-hub-signature-256'), `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`);
export type WhatsappMessage = { user: string } & ({ key: string; action: string } | { words: string; id: string } | object);
/** What people sent the company's number, in order: a press of one of our buttons, or their words. */
export function whatsappMessages(raw: string): WhatsappMessage[] {
  let b: Record<string, unknown>;
  try { b = obj(JSON.parse(raw)); } catch { return []; }
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(obj) : []);
  return list(b.entry).flatMap((e) => list(e.changes)).filter((c) => c.field === 'messages').flatMap((c) => list(obj(c.value).messages)).flatMap((m): WhatsappMessage[] => {
    const digits = text(m.from).replace(/^\+/, '');
    if (!/^\d{7,15}$/.test(digits)) return [];
    const user = `+${digits}`;
    const [action = '', key = ''] = text(obj(obj(m.interactive).button_reply).id).split(':');
    if (KEY.test(key)) return [{ user, key, action }];
    const words = text(obj(m.text).body).trim();
    return [words ? { user, words, id: text(m.id) } : { user }];
  });
}
