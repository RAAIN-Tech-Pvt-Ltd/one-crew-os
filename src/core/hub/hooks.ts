/**
 * The hub's addresses for chat services, `/hooks/<service>` (issues 386, 387 and 81). One request is a press or a reply: checked to
 * come from the service, matched to an employee by the id the service gives, kept as that person's answer, and answered
 * in the service's own form so that the person sees what happened. Every press is in the audit trail, also a refused one.
 */
import { employeeByContact, type Channel } from '../company/people.ts';
import { appendAudit } from './audit.ts';
import { takeLink } from './chat-links.ts';
import { CHAT_SECRETS, discordEvent, discordSigned, slackChallenge, slackPress, slackSigned, slackWords, teamsPress, teamsSigned, teamsWords, telegramPress, telegramQuestion, telegramSigned, telegramStart, telegramWords, type Words, whatsappMessages, whatsappSigned, WHATSAPP_VERIFY, same, type BotKeys, type Headers } from './chat.ts';
import { answerAsk, awaited, heard, POST_ACTIONS, topicOf } from './posts.ts';
import { takeWords } from './replies.ts';
import type { AskService } from '../delivery/post-approval.ts';
import { DISCORD_REPLY } from '../delivery/services.ts';
import type { Http } from './signin.ts';

export interface HookContext { root: string; home: string; audit: string; http: Http; now: () => number; env: NodeJS.ProcessEnv; botKeys: BotKeys; /** Someone said who they are in a chat app, which the company's records now hold. */ linked?: (who: string, via: Channel) => void }
export interface HookAnswer { status: number; body?: unknown }

const STRANGER = 'You are not linked to a person in this company, so this was not counted. Ask for: onecrew company people contact.';

/** The person behind a press, their answer kept, and what to tell them. Never throws: a refusal is an answer too. */
export function takePress(c: HookContext, via: Channel, p: { user: string; key: string; action: string; words?: string }, from: string): string {
  const person = employeeByContact(c.root, via, p.user);
  const note = (outcome: 'ok' | 'refused', detail: string): void => { appendAudit(c.audit, { who: person?.id ?? `${via} ${p.user.slice(0, 40)}`, what: 'post answer', scope: 'self', outcome, from, detail }); };
  if (!person) { note('refused', 'not in the employee registry'); return STRANGER; }
  try {
    const r = answerAsk(c.home, { key: p.key, by: person.id, action: p.action, ...(p.words ? { words: p.words } : {}), via }, c.now());
    note('ok', `${p.action}${r.repeat ? ', pressed again' : ''} on ${p.key.slice(0, 6)}`);
    return r.said;
  } catch (e) { const why = (e as Error).message; note('refused', why); return `Not counted: ${why.replace(/^refused: /, '')}.`; }
}

/** A code that links the sender to a person here: what to tell them, or undefined when their words hold none. */
function link(c: HookContext, via: Channel, w: { user: string; words: string }, from: string): string | undefined {
  const r = takeLink(c.root, c.home, via, w.user, w.words, c.now());
  if (!r) return undefined;
  appendAudit(c.audit, { who: r.who ?? `${via} ${w.user.slice(0, 40)}`, what: 'chat app link', scope: 'self', outcome: r.who ? 'ok' : 'refused', from, detail: via });
  if (r.who) c.linked?.(r.who, via);
  return r.said;
}

/** A person's own words, kept for whoever wrote to them last. The audit trail says that they answered, never what. */
function takeReply(c: HookContext, via: Channel, w: Words, from: string): boolean {
  const person = employeeByContact(c.root, via, w.user);
  const kept = person !== undefined && takeWords(c.home, person.id, via, w.words, w.id, c.now());
  if (person) appendAudit(c.audit, { who: person.id, what: 'message reply', scope: 'self', outcome: kept ? 'ok' : 'refused', from, detail: kept ? via : 'nobody wrote to them' });
  return kept;
}

const unsigned = (c: HookContext, from: string, detail: string): HookAnswer => { appendAudit(c.audit, { who: 'unknown', what: 'post answer', scope: 'self', outcome: 'refused', from, detail }); return { status: 401 }; };

type Service = (c: HookContext, h: Headers, raw: string, from: string) => Promise<HookAnswer>;

const slack: Service = async (c, h, raw, from) => {
  const secret = c.env[CHAT_SECRETS.slack];
  if (!secret) return { status: 404 };
  if (!slackSigned(secret, h, raw, c.now())) return unsigned(c, from, 'a Slack request with a wrong signature');
  const challenge = slackChallenge(raw), w = slackWords(raw);
  if (challenge !== undefined) return { status: 200, body: { challenge } };
  if (w) { takeReply(c, 'slack', w, from); return { status: 200 }; }
  const p = slackPress(raw);
  if (!p) return { status: 200 };
  const said = takePress(c, 'slack', p, from);
  // Slack wants its answer within three seconds, so the note to the person goes separately and only they see it.
  if (p.reply) void c.http(p.reply, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ response_type: 'ephemeral', replace_original: false, text: said }) }).catch(() => undefined);
  return { status: 200 };
};

const telegram: Service = async (c, h, raw, from) => {
  const secret = c.env[CHAT_SECRETS.telegram];
  if (!secret) return { status: 404 };
  if (!telegramSigned(secret, h)) return unsigned(c, from, 'a Telegram request with a wrong secret');
  const s = telegramStart(raw), linked = s && link(c, 'telegram', s, from);
  if (s) return { status: 200, ...(linked ? { body: { method: 'sendMessage', chat_id: s.chat, text: linked } } : {}) };
  const p = telegramPress(raw);
  if (!p) { const w = telegramWords(raw); if (w) takeReply(c, 'telegram', w, from); return { status: 200 }; }
  // Telegram takes one call as the answer to a request, so the hub needs no bot token.
  const asks = p.callback !== undefined && p.action !== 'approve' && employeeByContact(c.root, 'telegram', p.user) !== undefined;
  if (asks) return { status: 200, body: { method: 'sendMessage', chat_id: p.chat, text: telegramQuestion(p.action, p.key, topicOf(c.home, p.key) ?? 'this post'), reply_markup: { force_reply: true } } };
  const said = takePress(c, 'telegram', p, from);
  return { status: 200, body: p.callback ? { method: 'answerCallbackQuery', callback_query_id: p.callback, text: said.slice(0, 200), show_alert: true } : { method: 'sendMessage', chat_id: p.chat, text: said } };
};

const teams: Service = async (c, h, raw, from) => {
  const appId = c.env[CHAT_SECRETS.teams];
  if (!appId) return { status: 404 };
  if (!(await teamsSigned(appId, h, raw, c.botKeys, c.now()))) return unsigned(c, from, 'a Teams request without a valid token');
  const p = teamsPress(raw);
  if (!p) { const w = teamsWords(raw); if (w && link(c, 'teams', w, from) === undefined) takeReply(c, 'teams', w, from); return { status: 200 }; }
  return { status: 200, body: { statusCode: 200, type: 'application/vnd.microsoft.activity.message', value: takePress(c, 'teams', p, from) } };
};

/** WhatsApp has no answer to a press, so what became of it reaches the person from the computer that applied it. */
const whatsapp: Service = async (c, h, raw, from) => {
  const secret = c.env[CHAT_SECRETS.whatsapp];
  if (!secret) return { status: 404 };
  if (!whatsappSigned(secret, h, raw)) return unsigned(c, from, 'a WhatsApp request with a wrong signature');
  for (const m of whatsappMessages(raw)) {
    // Meta counts the message as the start of a chat, so from now on the company may write to them.
    if ('words' in m && link(c, 'whatsapp', m, from) !== undefined) { const now = employeeByContact(c.root, 'whatsapp', m.user); if (now) heard(c.home, now.id, c.now()); continue; }
    const person = employeeByContact(c.root, 'whatsapp', m.user);
    if ('key' in m) {
      const action = POST_ACTIONS.find((a) => a === m.action);
      // Their next message says what to change, or why not.
      if (person && action && action !== 'approve') { heard(c.home, person.id, c.now(), { key: m.key, action }); continue; }
      if (person) heard(c.home, person.id, c.now());
      takePress(c, 'whatsapp', m, from);
    } else if (person) {
      const waits = 'words' in m ? awaited(c.home, person.id, c.now()) : undefined;
      heard(c.home, person.id, c.now());
      if (waits && 'words' in m) takePress(c, 'whatsapp', { user: m.user, ...waits, words: m.words }, from);
      else if ('words' in m) takeReply(c, 'whatsapp', m, from);
    }
  }
  return { status: 200 };
};
/** Meta checks the address once: it answers with the number it was sent, when the word is the one that was set. */
export function whatsappCheck(env: NodeJS.ProcessEnv, q: URLSearchParams): string | undefined {
  const word = env[WHATSAPP_VERIFY];
  return word && q.get('hub.mode') === 'subscribe' && same(q.get('hub.verify_token') ?? '', word) ? (q.get('hub.challenge') ?? '').replace(/[^\w.-]/g, '').slice(0, 200) : undefined;
}

const discord: Service = async (c, h, raw, from) => {
  const key = c.env[CHAT_SECRETS.discord];
  if (!key) return { status: 404 };
  // Discord also sends a wrongly signed request now and then, and takes the address away when that is let in.
  if (!discordSigned(key, h, raw, c.now())) return unsigned(c, from, 'a Discord request with a wrong signature');
  const e = discordEvent(raw);
  // 64 shows the answer to that person only.
  const tell = (content: string): HookAnswer => ({ status: 200, body: { type: 4, data: { content, flags: 64, allowed_mentions: { parse: [] } } } });
  if (e?.kind === 'ping') return { status: 200, body: { type: 1 } };
  if (e?.kind === 'ask') return { status: 200, body: { type: 9, data: { custom_id: DISCORD_REPLY, title: 'Your answer', components: [{ type: 1, components: [{ type: 4, custom_id: 'words', style: 2, label: 'Your answer', required: true, max_length: 4000 }] }] } } };
  if (e?.kind === 'code') return tell(link(c, 'discord', e, from) ?? 'That is not a code. Press Link me in OneCrew OS to get one.');
  if (e?.kind === 'reply') return tell(takeReply(c, 'discord', e, from) ? 'Sent.' : employeeByContact(c.root, 'discord', e.user) ? 'Not sent: nobody in OneCrew OS wrote to you in the last two weeks.' : 'Not sent: you are not linked to a person in OneCrew OS. Press Link me there first.');
  return tell('OneCrew OS does not know that.');
};

export const HOOKS: Record<AskService | 'discord', Service> = { slack, telegram, teams, whatsapp, discord };
