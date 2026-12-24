import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { GRAPH_VERSION, sendDiscord, sendTeams, sendTelegram, sendWhatsapp, teamsUrlOk, whatsappParams } from '../src/core/delivery/chat.ts';
import { deliverCommand } from '../src/core/delivery/cli.ts';
import { BUILT, checkConfig, PLANNED, render, type Config, type Message, type Target } from '../src/core/delivery/router.ts';
import type { postSync } from '../src/core/delivery/sync-io.ts';

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), `crew-chat-${p}-`));
const msg = (o: Partial<Message> = {}): Message => ({ key: 'k1', source: 'qa', kind: 'finding', severity: 'high', title: 'Checkout test fails', scopes: ['company'], item: 'I-0001', link: 'https://example.test/run/7', ...o });
const check = (t: Target): string => checkConfig({ version: 1, targets: [t], rules: [] }).join('\n');
const TEAMS = 'https://prod-12.westus.logic.azure.com:443/workflows/abc123/triggers/manual/paths/invoke?api-version=2016-06-01&sp=%2Ftriggers&sv=1.0&sig=SECRETSIG123';
const DISCORD = 'https://discord.com/api/webhooks/123456789/AbcDEF_ghi-SECRET';
const TG = '123456789:AAEhBOweik9ai2o4kmZ9SECRETbotTOKEN0';
const teams: Target = { name: 'teams', kind: 'teams', secretEnv: 'CREW_TEAMS' };
const discord: Target = { name: 'disc', kind: 'discord', secretEnv: 'CREW_DISCORD' };
const telegram: Target = { name: 'tg', kind: 'telegram', secretEnv: 'CREW_TG', chat: '-1001234567890' };
const whatsapp: Target = { name: 'wa', kind: 'whatsapp', secretEnv: 'CREW_WA', to: '+9779800000000', phoneId: '106540352242922', template: 'onecrew_alert', lang: 'en_US' };

type Call = { url: string; headers: Record<string, string>; body: Record<string, unknown> };
const recorder = (answer: ReturnType<typeof postSync> = { status: 200, text: '{}' }): { calls: Call[]; post: typeof postSync } => {
  const calls: Call[] = [];
  return { calls, post: (url, headers, body) => { calls.push({ url, headers, body: JSON.parse(body) }); return answer; } };
};
const secretFree = (secret: string) => (e: Error): boolean => !e.message.includes(secret);

test('every channel is a built, free target, and each one\'s settings are checked', () => {
  for (const k of ['teams', 'discord', 'telegram', 'whatsapp']) assert.ok((BUILT as readonly string[]).includes(k), k);
  assert.equal(PLANNED.length, 0);
  for (const t of [teams, discord, telegram, whatsapp]) {
    assert.equal(check(t), '', t.kind);
    assert.match(check({ ...t, secretEnv: undefined }), /needs --secret-env/, t.kind);
  }
  assert.equal(check({ ...telegram, chat: '@crew_alerts' }), '');
  for (const chat of [undefined, '@ab', 'crew', '12 34']) assert.match(check({ ...telegram, chat }), /needs --chat/, String(chat));
  assert.equal(check({ ...whatsapp, to: '9779800000000' }), '');
  for (const to of [undefined, '+977 980', '+9779800000000,+9779811111111', '+12']) assert.match(check({ ...whatsapp, to }), /needs --to, one phone number/, String(to));
  assert.match(check({ ...whatsapp, phoneId: 'abc' }), /needs --phone-id/);
  assert.match(check({ ...whatsapp, template: 'OneCrew Alert' }), /needs --template/);
  assert.match(check({ ...whatsapp, lang: 'english' }), /needs --lang/);
  assert.match(check({ ...teams, chat: TEAMS }), /looks like a secret or an address/);

  const root = tmp('root');
  const out: string[] = [];
  const run = (a: string[]): number => deliverCommand(a, root, (l) => out.push(l)) as number;
  assert.equal(run(['target', 'add', 'wa', '--kind', 'whatsapp', '--to', '+9779800000000', '--phone-id', '106540352242922', '--template', 'onecrew_alert', '--lang', 'en_US', '--secret-env', 'CREW_WA']), 0, out.join('\n'));
  assert.equal(run(['target', 'add', 'tg', '--kind', 'telegram', '--chat', '@crew_alerts', '--secret-env', 'CREW_TG']), 0, out.join('\n'));
  assert.equal(run(['target', 'add', 'disc', '--kind', 'discord', '--secret-env', DISCORD]), 1, 'a webhook address in place of a variable name is refused');
  assert.deepEqual((JSON.parse(readFileSync(join(root, '.onecrew', 'delivery.json'), 'utf8')) as Config).targets, [
    { name: 'wa', kind: 'whatsapp', to: '+9779800000000', phoneId: '106540352242922', template: 'onecrew_alert', lang: 'en_US', secretEnv: 'CREW_WA' },
    { name: 'tg', kind: 'telegram', chat: '@crew_alerts', secretEnv: 'CREW_TG' },
  ]);
  out.length = 0;
  assert.equal(run(['targets']), 0);
  assert.match(out.join('\n'), /wa {2}whatsapp {2}template onecrew_alert \(en_US\) to \+9779800000000/);
  assert.match(out.join('\n'), /tg {2}telegram {2}to @crew_alerts/);
  assert.doesNotMatch(out.join('\n'), /not built/);
});

test('teams posts one card to the workflow, with no link a title could fake, and keeps the address secret', () => {
  assert.ok(teamsUrlOk(TEAMS));
  assert.ok(teamsUrlOk('https://default1234.56.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/abc/triggers/manual/paths/invoke?api-version=1&sig=x'));
  for (const bad of ['http://prod-12.westus.logic.azure.com/workflows/x', 'https://evil.test/logic.azure.com', 'https://logic.azure.com.evil.test/x', 'https://u:p@prod.logic.azure.com/x', 'https://u@prod.logic.azure.com/x', 'https://prod.logic.azure.com:8443/x', 'https://acme.webhook.office.com/webhookb2/x', 'not a url']) assert.equal(teamsUrlOk(bad), false, bad);
  const { calls, post } = recorder({ status: 202, text: '' });
  assert.throws(() => sendTeams(teams, 'x', {}, post), /set the CREW_TEAMS environment variable to the address of the Teams workflow/);
  assert.throws(() => sendTeams(teams, 'x', { CREW_TEAMS: 'https://evil.test/x' }, post), /CREW_TEAMS is not a Teams workflow address/);
  assert.equal(calls.length, 0);
  sendTeams(teams, render(msg({ title: 'Pay [here](https://evil.test) now' })), { CREW_TEAMS: TEAMS }, post);
  assert.equal(calls[0]!.url, TEAMS);
  const att = (calls[0]!.body.attachments as { contentType: string; content: { type: string; body: { text: string; weight?: string }[] } }[])[0]!;
  assert.equal(att.contentType, 'application/vnd.microsoft.card.adaptive');
  assert.equal(att.content.type, 'AdaptiveCard');
  assert.equal(att.content.body[0]!.text, '\\[high\\] Pay \\[here\\](https://evil.test) now (from qa, Inbox I-0001) https://example.test/run/7');
  sendTeams(teams, '2 messages from OneCrew OS:\n- a\n- b', { CREW_TEAMS: TEAMS }, post);
  assert.deepEqual((calls[1]!.body.attachments as { content: { body: { text: string; weight?: string }[] } }[])[0]!.content.body.map((b) => [b.text, b.weight]), [['2 messages from OneCrew OS:', 'Bolder'], ['- a', undefined], ['- b', undefined]]);
  assert.throws(() => sendTeams(teams, 'x', { CREW_TEAMS: TEAMS }, () => ({ status: 400, text: `bad request for ${TEAMS}` })), (e: Error) => /Teams answered 400/.test(e.message) && secretFree('SECRETSIG123')(e));
  assert.throws(() => sendTeams(teams, 'x', { CREW_TEAMS: TEAMS }, () => ({ status: 0, text: '', error: 'ENOTFOUND' })), /Teams was not reached: ENOTFOUND/);
});

test('discord posts to the webhook with mentions switched off, links escaped and the length capped', () => {
  const { calls, post } = recorder({ status: 204, text: '' });
  assert.throws(() => sendDiscord(discord, 'x', {}, post), /set the CREW_DISCORD environment variable to the Discord webhook address/);
  for (const bad of ['https://evil.test/api/webhooks/1/x', 'http://discord.com/api/webhooks/1/x', 'https://discord.com.evil.test/api/webhooks/1/x', 'https://discord.com/api/webhooks/abc/x']) assert.throws(() => sendDiscord(discord, 'x', { CREW_DISCORD: bad }, post), /is not a Discord webhook address/, bad);
  assert.equal(calls.length, 0);
  sendDiscord(discord, '[high] @everyone see [this](https://evil.test)', { CREW_DISCORD: DISCORD }, post);
  assert.deepEqual(calls[0], { url: DISCORD, headers: { 'content-type': 'application/json' }, body: { content: '\\[high\\] @everyone see \\[this\\](https://evil.test)', allowed_mentions: { parse: [] } } });
  sendDiscord(discord, 'x'.repeat(5000), { CREW_DISCORD: 'https://canary.discord.com/api/webhooks/1/y' }, post);
  assert.equal((calls[1]!.body.content as string).length, 2000);
  assert.throws(() => sendDiscord(discord, 'x', { CREW_DISCORD: DISCORD }, () => ({ status: 404, text: `Unknown Webhook ${DISCORD}` })), (e: Error) => /Discord answered 404: Unknown Webhook/.test(e.message) && secretFree('SECRET')(e));
});

test('telegram sends plain text as the bot to the chat, and the token never shows', () => {
  const { calls, post } = recorder({ status: 200, text: '{"ok":true}' });
  assert.throws(() => sendTelegram(telegram, 'x', {}, post), /set the CREW_TG environment variable to the Telegram bot token/);
  assert.throws(() => sendTelegram(telegram, 'x', { CREW_TG: 'not-a-token' }, post), /CREW_TG is not a Telegram bot token/);
  assert.throws(() => sendTelegram({ ...telegram, chat: undefined }, 'x', { CREW_TG: TG }, post), /needs --chat/, 'a hand-edited file is checked again');
  assert.equal(calls.length, 0);
  sendTelegram(telegram, '[high] <b>Checkout</b> *fails*', { CREW_TG: TG }, post);
  assert.deepEqual(calls[0], { url: `https://api.telegram.org/bot${TG}/sendMessage`, headers: { 'content-type': 'application/json' }, body: { chat_id: '-1001234567890', text: '[high] <b>Checkout</b> *fails*', link_preview_options: { is_disabled: true } } });
  assert.ok(!('parse_mode' in calls[0]!.body), 'no formatting, so nothing in a title is read as markup');
  sendTelegram(telegram, 'y'.repeat(9000), { CREW_TG: TG }, post);
  assert.equal((calls[1]!.body.text as string).length, 4096);
  for (const [answer, why] of [[{ status: 400, text: '{"ok":false,"description":"Bad Request: chat not found"}' }, /Telegram answered 400: .*chat not found/], [{ status: 0, text: '', error: `fetch failed for https://api.telegram.org/bot${TG}/sendMessage` }, /Telegram was not reached/]] as const) {
    assert.throws(() => sendTelegram(telegram, 'x', { CREW_TG: TG }, () => answer), (e: Error) => why.test(e.message) && secretFree('SECRETbotTOKEN')(e));
  }
});

test('whatsapp sends the approved template through Meta\'s Cloud API with the title, the source and the Inbox item', () => {
  const { calls, post } = recorder({ status: 200, text: '{"messages":[{"id":"wamid.X"}]}' });
  assert.throws(() => sendWhatsapp(whatsapp, msg(), 'x', {}, post), /set the CREW_WA environment variable to the WhatsApp access token/);
  assert.throws(() => sendWhatsapp(whatsapp, msg(), 'x', { CREW_WA: 'two words' }, post), /is not a WhatsApp access token/);
  assert.throws(() => sendWhatsapp({ ...whatsapp, to: '+1 555' }, msg(), 'x', { CREW_WA: 'EAAtoken' }, post), /needs --to/);
  assert.equal(calls.length, 0);
  sendWhatsapp(whatsapp, msg({ title: 'Checkout\n\tfails     badly' }), 'ignored', { CREW_WA: 'EAAtoken' }, post);
  assert.deepEqual(calls[0], {
    url: `https://graph.facebook.com/${GRAPH_VERSION}/106540352242922/messages`,
    headers: { 'content-type': 'application/json', authorization: 'Bearer EAAtoken' },
    body: { messaging_product: 'whatsapp', to: '9779800000000', type: 'template', template: { name: 'onecrew_alert', language: { code: 'en_US' }, components: [{ type: 'body', parameters: [{ type: 'text', text: '[high] Checkout fails badly' }, { type: 'text', text: 'qa' }, { type: 'text', text: 'onecrew inbox show I-0001' }] }] } },
  });
  assert.equal(JSON.stringify(calls[0]!.body).includes('example.test'), false, 'the link and nothing else beyond the three variables is sent');
  assert.deepEqual(whatsappParams(undefined, '3 messages from OneCrew OS:\n- a\n- b\n- c'), ['3 messages from OneCrew OS', 'OneCrew OS', 'onecrew inbox'], 'a digest is one message that says how many');
  assert.deepEqual(whatsappParams(msg({ item: undefined, source: '   ' }), 'x'), ['[high] Checkout test fails', '-', 'onecrew inbox'], 'Meta refuses an empty variable');
  assert.equal(whatsappParams(msg({ title: 't'.repeat(500) }), 'x')[0].length, 200);
  assert.throws(() => sendWhatsapp(whatsapp, msg(), 'x', { CREW_WA: 'EAAsecretTOKEN' }, () => ({ status: 400, text: '{"error":{"message":"Template name does not exist in the translation","code":132001}} EAAsecretTOKEN' })), (e: Error) => /WhatsApp answered 400: .*Template name does not exist/.test(e.message) && secretFree('EAAsecretTOKEN')(e));
});
