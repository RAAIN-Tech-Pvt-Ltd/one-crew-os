/**
 * Asking a person in their chat to approve a post (issue 386). This is the one message that carries what it is about: the
 * approver has to read the whole post. So it never goes through the delivery rules, which could reach anyone: it is sent
 * to one approver at a time, to the id the employee registry holds for them. With a key its buttons answer through the
 * company's hub; without one it says where to answer.
 */
import { openAsBlob } from 'node:fs';
import { basename } from 'node:path';
import type { Channel } from '../company/people.ts';
import { slackText } from './channels.ts';
import { answered, asWritten, SLACK_API, TELEGRAM_API, TELL, teamsActivity, whatsappCall, type To } from './services.ts';

export interface PostPart { account: string; title?: string; text: string; media: { path: string; type: string; alt: string; made: boolean }[] }
export interface PostAskMessage {
  topic: string;
  /** When it goes out, in words. */
  when: string;
  parts: PostPart[];
  /** Lines the approver must know before saying yes, such as a post only the account's owner will see. */
  warnings: string[];
  /** Links the buttons to the post on the hub; left out when no hub can be reached from the chat service. */
  key?: string;
  /** Where to answer without buttons. */
  where: string;
}
export interface AskSend extends To { ask: PostAskMessage; /** WhatsApp only: whether the person wrote within the last day, so that the company may write freely. */ open?: boolean }
/** The services with buttons that answer a post. */
export type AskService = Exclude<Channel, 'discord'>;

/** Text cut into pieces a service takes, at line ends where it can. */
export function pieces(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const at = rest.lastIndexOf('\n', max);
    const cut = at > max / 2 ? at : max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  return [...out, rest];
}
const heading = (p: PostPart): string => `${p.account}${p.title ? `: ${p.title}` : ''}`;
const mediaLine = (p: PostPart): string[] => p.media.map((m) => `[${m.type}${m.made ? ', made by a generator' : ''}: ${m.alt}]`);
export const wholePost = (a: PostAskMessage): string => [`A post waits for your approval: ${a.topic}`, `It goes out ${a.when}.`, ...a.warnings.map((w) => `Note: ${w}`), ...a.parts.flatMap((p) => ['', `${heading(p)}`, p.text, ...mediaLine(p)])].join('\n');

// ---- Slack: a direct message from the company's own app ------------------------------------------------------------

export function slackBlocks(a: PostAskMessage): unknown[] {
  const section = (text: string): unknown[] => pieces(text, 2900).map((t) => ({ type: 'section', text: { type: 'mrkdwn', text: slackText(t) || ' ', verbatim: true } }));
  const button = (action: string, text: string, style?: string) => ({ type: 'button', action_id: `post_${action}`, value: a.key, text: { type: 'plain_text', text }, ...(style ? { style } : {}) });
  return [
    { type: 'header', text: { type: 'plain_text', text: `Post for approval: ${a.topic}`.slice(0, 150) } },
    ...section([`It goes out ${a.when}.`, ...a.warnings.map((w) => `Note: ${w}`)].join('\n')),
    ...a.parts.flatMap((p) => [{ type: 'divider' }, { type: 'context', elements: [{ type: 'plain_text', text: heading(p).slice(0, 2000) }] }, ...section([p.text, ...mediaLine(p)].join('\n'))]),
    { type: 'divider' },
    ...(a.key ? [
      { type: 'input', block_id: 'post_words', optional: true, label: { type: 'plain_text', text: 'What to change, or why not' }, element: { type: 'plain_text_input', action_id: 'post_words', multiline: true, max_length: 500 } },
      { type: 'actions', elements: [button('approve', 'Approve', 'primary'), button('change', 'Ask for a change'), button('reject', 'Reject', 'danger')] },
    ] : section(a.where)),
  ];
}

async function slack({ to, ask, secret, fetch }: AskSend): Promise<'sent'> {
  const call = async (method: string, body: Record<string, unknown> | URLSearchParams): Promise<Record<string, unknown>> => answered('Slack', await fetch(`${SLACK_API}/${method}`, body instanceof URLSearchParams
    ? { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body }
    : { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) }), secret);
  const sent = await call('chat.postMessage', { channel: to, text: `A post waits for your approval: ${slackText(ask.topic)}`, blocks: slackBlocks(ask), unfurl_links: false, unfurl_media: false });
  // Each picture or video goes under the message once, even when several accounts share it.
  const files = new Map(ask.parts.flatMap((p) => p.media).map((m) => [m.path, m]));
  for (const m of files.values()) {
    const blob = await openAsBlob(m.path);
    const up = await call('files.getUploadURLExternal', new URLSearchParams({ filename: basename(m.path), length: String(blob.size), alt_txt: m.alt.slice(0, 1000) }));
    const put = await fetch(String(up.upload_url), { method: 'POST', body: blob });
    if (!put.ok) throw new Error(`Slack did not take a picture: ${put.status}`);
    await call('files.completeUploadExternal', { files: [{ id: up.file_id, title: m.alt.slice(0, 200) }], channel_id: sent.channel, thread_ts: sent.ts });
  }
  return 'sent';
}

// ---- Telegram: a private message from the company's bot ------------------------------------------------------------

async function telegram({ to, ask, secret, fetch }: AskSend): Promise<'sent'> {
  const call = async (method: string, body: string | FormData, headers?: Record<string, string>): Promise<void> => { await answered('Telegram', await fetch(`${TELEGRAM_API}/bot${secret}/${method}`, { method: 'POST', body, ...(headers ? { headers } : {}) }), secret); };
  const files = new Map(ask.parts.flatMap((p) => p.media).map((m) => [m.path, m]));
  for (const m of files.values()) {
    const kind = m.type.startsWith('video/') ? 'video' : 'photo';
    const form = new FormData();
    form.set('chat_id', to);
    form.set('caption', m.alt.slice(0, 1000));
    form.set(kind, await openAsBlob(m.path, { type: m.type }), basename(m.path));
    await call(kind === 'video' ? 'sendVideo' : 'sendPhoto', form);
  }
  const text = pieces(ask.key ? wholePost(ask) : `${wholePost(ask)}\n\n${ask.where}`, 4096);
  const buttons = ask.key ? { inline_keyboard: [[{ text: 'Approve', callback_data: `approve:${ask.key}` }], [{ text: 'Ask for a change', callback_data: `change:${ask.key}` }, { text: 'Reject', callback_data: `reject:${ask.key}` }]] } : undefined;
  // The buttons are on the last piece, so they come after the whole post.
  for (const [i, part] of text.entries()) await call('sendMessage', JSON.stringify({ chat_id: to, text: part, link_preview_options: { is_disabled: true }, ...(buttons && i === text.length - 1 ? { reply_markup: buttons } : {}) }), { 'content-type': 'application/json' });
  return 'sent';
}

// ---- Teams: a card from the company's own bot ----------------------------------------------------------------------

export function teamsCard(a: PostAskMessage): Record<string, unknown> {
  const block = (text: string, o: object = {}): unknown => ({ type: 'TextBlock', wrap: true, text: asWritten(text), ...o });
  const pictures = a.parts.some((p) => p.media.length);
  const action = (verb: string, title: string, style?: string) => ({ type: 'Action.Execute', verb: `post_${verb}`, title, data: { key: a.key }, ...(style ? { style } : {}) });
  return {
    type: 'AdaptiveCard', $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', version: '1.4',
    body: [
      block(`Post for approval: ${a.topic}`, { size: 'Medium', weight: 'Bolder' }), block(`It goes out ${a.when}.`),
      ...a.warnings.map((w) => block(`Note: ${w}`, { color: 'Warning' })),
      ...a.parts.flatMap((p) => [block(heading(p), { weight: 'Bolder', separator: true, spacing: 'Medium' }), block([p.text, ...mediaLine(p)].join('\n'))]),
      ...(pictures || !a.key ? [block(`${a.key ? 'To see the pictures: ' : ''}${a.where}`, { isSubtle: true, separator: true })] : []),
      ...(a.key ? [{ type: 'Input.Text', id: 'words', isMultiline: true, maxLength: 500, label: 'What to change, or why not' }] : []),
    ],
    ...(a.key ? { actions: [action('approve', 'Approve', 'positive'), action('change', 'Ask for a change'), action('reject', 'Reject', 'destructive')] } : {}),
  };
}
const teams = async (s: AskSend): Promise<'sent'> => { await teamsActivity(s, { summary: `Post for approval: ${s.ask.topic}`, attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: teamsCard(s.ask) }] }); return 'sent'; };

// ---- WhatsApp: messages from the company's own number --------------------------------------------------------------

/**
 * WhatsApp lets a business write its own words only to someone who wrote to it in the last day. Anyone else first gets the
 * template Meta approved, with the topic; the post follows once they answer it with anything.
 */
async function whatsapp(s: AskSend): Promise<'sent' | 'invited'> {
  const { ask, service } = s, to = s.to.replace(/^\+/, '');
  if (!s.open) {
    if (!service.template || !service.lang) throw new Error('WhatsApp needs an approved template to write first: set template and lang for whatsapp in .onecrew/chat.json');
    await whatsappCall(s, 'messages', { messaging_product: 'whatsapp', to, type: 'template', template: { name: service.template, language: { code: service.lang }, components: [{ type: 'body', parameters: [{ type: 'text', text: ask.topic.replace(/\s+/g, ' ').slice(0, 200) }] }] } });
    return ask.key ? 'invited' : 'sent';
  }
  for (const m of new Map(ask.parts.flatMap((p) => p.media).map((x) => [x.path, x])).values()) {
    const form = new FormData();
    form.set('messaging_product', 'whatsapp');
    form.set('type', m.type);
    form.set('file', await openAsBlob(m.path, { type: m.type }), basename(m.path));
    const kind = m.type.startsWith('video/') ? 'video' : 'image';
    await whatsappCall(s, 'messages', { messaging_product: 'whatsapp', to, type: kind, [kind]: { id: (await whatsappCall(s, 'media', form)).id, caption: m.alt.slice(0, 1000) } });
  }
  for (const part of pieces(wholePost(ask), 4096)) await TELL.whatsapp(s, part);
  const button = (action: string, title: string) => ({ type: 'reply', reply: { id: `${action}:${ask.key}`, title } });
  await whatsappCall(s, 'messages', { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'interactive', interactive: { type: 'button', body: { text: 'Approve this post? To ask for a change or to reject it, press the button and then write what to change, or why not, in your next message.' }, action: { buttons: [button('approve', 'Approve'), button('change', 'Ask for a change'), button('reject', 'Reject')] } } });
  return 'sent';
}

export const ASK: Record<AskService, (s: AskSend) => Promise<'sent' | 'invited'>> = { slack, telegram, teams, whatsapp };
