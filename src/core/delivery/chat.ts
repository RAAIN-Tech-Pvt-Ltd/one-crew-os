/**
 * The Teams, Discord, Telegram and WhatsApp delivery targets (issue 259), free like every other target. Each sends what
 * every target gets, the message line (title, source, Inbox item and link), never a finding's detail or evidence, and
 * none of them reads answers back. Each one's secret comes from the environment variable the target names: the Teams
 * workflow address, the Discord webhook address, the Telegram bot token or the WhatsApp access token. The delivery file
 * holds only the variable's name.
 */
import { checkConfig, type Message, type Target } from './router.ts';
import { postSync, redact } from './sync-io.ts';

type Env = Record<string, string | undefined>;
type Post = typeof postSync;

/** The Graph API version the WhatsApp Cloud API is called with (v26.0 was released on 2026-07-29). */
export const GRAPH_VERSION = 'v26.0';

const secretOf = (target: Target, env: Env, what: string): string => {
  // The delivery file can be edited by hand, so the target is checked again before anything is sent.
  const wrong = checkConfig({ version: 1, targets: [target], rules: [] });
  if (wrong.length) throw new Error(wrong.join('; '));
  const v = target.secretEnv ? env[target.secretEnv]?.trim() : undefined;
  if (!v) throw new Error(`set the ${target.secretEnv ?? 'secret'} environment variable to ${what}`);
  return v;
};

const send = (service: string, url: string, body: unknown, post: Post, secret: string, headers: Record<string, string> = {}): string => {
  const r = post(url, { 'content-type': 'application/json', ...headers }, JSON.stringify(body));
  if (r.status >= 200 && r.status < 300) return r.text;
  throw new Error(redact(r.status ? `${service} answered ${r.status}${r.text ? `: ${r.text.slice(0, 160)}` : ''}` : `${service} was not reached: ${r.error ?? 'no answer'}`, secret, url));
};

/** Square brackets are escaped, so a title cannot turn into a link with other words on it. */
const noLinks = (text: string): string => text.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
const cap = (text: string, n: number): string => (text.length <= n ? text : `${text.slice(0, n - 1)}…`);

/**
 * Teams: a workflow made in Teams from the template "Send webhook alerts to a channel" (Microsoft retired the older
 * connector webhooks in May 2026). Only an https address on the workflow services is used.
 */
export function teamsUrlOk(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password && (u.port === '' || u.port === '443') && /^[a-z0-9.-]+\.(logic\.azure\.com|api\.powerplatform\.com)$/i.test(u.hostname);
  } catch { return false; }
}
export function sendTeams(target: Target, text: string, env: Env = process.env, post: Post = postSync): void {
  const url = secretOf(target, env, 'the address of the Teams workflow');
  if (!teamsUrlOk(url)) throw new Error(`${target.secretEnv} is not a Teams workflow address (https://...logic.azure.com/... or https://...api.powerplatform.com/...)`);
  const card = { type: 'AdaptiveCard', $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', version: '1.4', body: text.split('\n').map((line, i) => ({ type: 'TextBlock', text: noLinks(line), wrap: true, ...(i === 0 ? { weight: 'Bolder' } : {}) })) };
  send('Teams', url, { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: card }] }, post, url);
}

/** Discord: a channel webhook. Mentions are switched off, so a message never pings anyone. */
export const DISCORD_HOOK = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;
export function sendDiscord(target: Target, text: string, env: Env = process.env, post: Post = postSync): void {
  const url = secretOf(target, env, 'the Discord webhook address');
  if (!DISCORD_HOOK.test(url)) throw new Error(`${target.secretEnv} is not a Discord webhook address (https://discord.com/api/webhooks/...)`);
  send('Discord', url, { content: cap(noLinks(text), 2000), allowed_mentions: { parse: [] } }, post, url);
}

/** Telegram: a bot sends plain text (no formatting, no link previews) to one chat, a numeric id or @channel. */
export const TELEGRAM_TOKEN = /^\d{5,15}:[\w-]{30,}$/;
export function sendTelegram(target: Target, text: string, env: Env = process.env, post: Post = postSync): void {
  const token = secretOf(target, env, 'the Telegram bot token');
  if (!TELEGRAM_TOKEN.test(token)) throw new Error(`${target.secretEnv} is not a Telegram bot token (digits, a colon, then letters)`);
  send('Telegram', `https://api.telegram.org/bot${token}/sendMessage`, { chat_id: target.chat, text: cap(text, 4096), link_preview_options: { is_disabled: true } }, post, token);
}

/**
 * WhatsApp: Meta's Cloud API. A business may only start a conversation with a template that Meta approved, so the target
 * names one, in the utility category, whose body has three variables: {{1}} the severity and title, {{2}} the source,
 * {{3}} the Inbox item. Meta charges the business's own account for each delivered template message.
 */
export function whatsappParams(m: Message | undefined, text: string): [string, string, string] {
  // Meta refuses a variable with a line break, a tab or more than four spaces in a row.
  const one = (s: string, n: number): string => cap(s.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim(), n) || '-';
  if (!m) return [one(text.split('\n')[0]!.replace(/:$/, ''), 200), 'OneCrew OS', 'onecrew inbox'];
  return [one(`[${m.severity}] ${m.title}`, 200), one(m.source, 60), m.item ? `onecrew inbox show ${m.item}` : 'onecrew inbox'];
}
export function sendWhatsapp(target: Target, m: Message | undefined, text: string, env: Env = process.env, post: Post = postSync): void {
  const token = secretOf(target, env, 'the WhatsApp access token');
  if (/\s/.test(token)) throw new Error(`${target.secretEnv} is not a WhatsApp access token`);
  const [a, b, c] = whatsappParams(m, text);
  // One number per target, so a retry never sends a second copy to someone who already has it.
  send('WhatsApp', `https://graph.facebook.com/${GRAPH_VERSION}/${target.phoneId}/messages`, {
    messaging_product: 'whatsapp', to: target.to!.replace(/^\+/, ''), type: 'template',
    template: { name: target.template, language: { code: target.lang }, components: [{ type: 'body', parameters: [a, b, c].map((t) => ({ type: 'text', text: t })) }] },
  }, post, token, { authorization: `Bearer ${token}` });
}
