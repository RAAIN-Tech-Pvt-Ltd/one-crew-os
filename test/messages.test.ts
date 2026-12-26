/** Messages to colleagues and channels: who gets them, the first yes, and the way back for answers (#81). */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setContact } from '../src/core/company/people.ts';
import { chatServices } from '../src/core/delivery/services.ts';
import { messageCommand } from '../src/core/messages/cli.ts';
import { compose, messages, takeReplies, type MessageDesk } from '../src/core/messages/messages.ts';
import { appLink } from '../src/core/messages/open.ts';
import { answerItem, inboxEntries } from '../src/core/roles/service.ts';
import { hubFor } from './fixtures/social-chat.ts';
import { memorySecrets } from './fixtures/secrets.ts';
import { people, workspace } from './fixtures/social.ts';

const NOW = Date.parse('2027-01-04T09:00:00Z');
const SECRETS = { SLACK: 'xoxb-1', TG_BOT: '12345:abc', TEAMS: 's', WA_TOKEN: 'EAAG', DISCORD: 'bot-token' };
const ID = '11111111-2222-4333-8444-555555555555';
const SERVICES = { slack: { secretEnv: 'SLACK' }, telegram: { secretEnv: 'TG_BOT' }, discord: { secretEnv: 'DISCORD' }, teams: { secretEnv: 'TEAMS', appId: ID, tenantId: ID }, whatsapp: { secretEnv: 'WA_TOKEN', phoneId: '123456789' } };

function office(env: NodeJS.ProcessEnv = {}) {
  const w = workspace();
  people(w.root);
  mkdirSync(join(w.root, '.onecrew'), { recursive: true });
  writeFileSync(join(w.root, '.onecrew', 'chat.json'), JSON.stringify({ version: 1, services: SERVICES }));
  setContact(w.root, 'maya', { slack: 'U0MAYA000', telegram: '777001', teams: ID, whatsapp: '+9779800000001', discord: '123456789012345678' });
  const sent: { url: string; auth: string; json: Record<string, unknown> }[] = [], lines: string[] = [];
  const desk: Omit<MessageDesk, 'root'> = {
    home: w.home, now: () => NOW, env: { ...SECRETS, ...env }, secrets: memorySecrets(),
    fetch: async (url, init) => {
      let json: Record<string, unknown> = {};
      try { json = JSON.parse(String(init.body)) as Record<string, unknown>; } catch { /* a form */ }
      sent.push({ url, auth: String((init.headers as Record<string, string> | undefined)?.authorization ?? ''), json });
      return new Response(JSON.stringify({ ok: true, id: '99', access_token: 'tok' }));
    },
  };
  const run = async (...args: string[]) => { lines.length = 0; const code = await messageCommand(args, w.root, { ...desk, out: (l) => lines.push(l) }); return { code, text: lines.join('\n') }; };
  return { ...w, desk, sent, run };
}

test('the first message to someone is shown, goes out on a yes, and later ones go straight out', async () => {
  const s = office();
  const first = await s.run('The checkout test fails', '--to', 'maya', '--by', 'sam', '--about', 'https://ci.example.com/run/7');
  assert.equal(first.code, 0);
  assert.match(first.text, /To maya on slack, for the first time:[\s\S]*The checkout test fails\nhttps:\/\/ci\.example\.com\/run\/7\n\nFrom sam, sent with OneCrew OS[\s\S]*Nothing was sent/);
  assert.equal(s.sent.length, 0);
  assert.match((await s.run('The checkout test fails', '--to', 'maya', '--by', 'sam', '--yes')).text, /M-1 sent to maya on slack/);
  assert.match((await s.run('It passes <now>', '--to', 'maya', '--by', 'sam')).text, /M-2 sent/);
  assert.deepEqual(s.sent.map((c) => [c.url, c.auth, c.json.channel]), [['https://slack.com/api/chat.postMessage', 'Bearer xoxb-1', 'U0MAYA000'], ['https://slack.com/api/chat.postMessage', 'Bearer xoxb-1', 'U0MAYA000']]);
  assert.match(String(s.sent[1]!.json.text), /^It passes &lt;now&gt;/, 'the words can make no link or mention');
  assert.match((await s.run('Hi', '--to', 'maya', '--by', 'sam', '--on', 'telegram')).text, /for the first time/, 'another service is another place');
});

test('each service gets the words in its own form', async () => {
  const s = office();
  for (const on of ['telegram', 'discord', 'teams']) assert.equal((await s.run('*Look* @everyone', '--to', 'maya', '--by', 'sam', '--on', on, '--yes')).code, 0, on);
  const to = (part: string) => s.sent.filter((c) => c.url.includes(part));
  assert.deepEqual([to('telegram')[0]!.url, to('telegram')[0]!.json.chat_id], ['https://api.telegram.org/bot12345:abc/sendMessage', '777001']);
  assert.deepEqual([to('discord')[0]!.json, to('discord').at(-1)!.json.allowed_mentions, to('discord').at(-1)!.auth], [{ recipient_id: '123456789012345678' }, { parse: [] }, 'Bot bot-token']);
  assert.match(String(to('trafficmanager')[1]!.json.text), /\\\*Look\\\*/);
  const wa = await s.run('Hi', '--to', 'maya', '--by', 'sam', '--on', 'whatsapp', '--yes');
  assert.equal(wa.code, 1);
  assert.match(wa.text, /only to someone who wrote to its number in the last day/);
});

test('an agent\'s first message waits in the Inbox, and a person\'s answer sends it or stops it', async () => {
  const s = office({ CLAUDECODE: '1' });
  assert.match((await s.run('May I merge #12?', '--to', 'maya', '--yes')).text, /M-1 waits for a person's yes in the Inbox \(I-0001\)/, '--yes is a person\'s word, not an agent\'s');
  assert.match((await s.run('And this?', '--to', 'maya')).text, /I-0002/);
  assert.equal(s.sent.length, 0);
  const w = { root: s.root, home: s.home };
  assert.match(inboxEntries(w).find((i) => i.id === 'I-0001')!.wouldWrite.join('\n'), /would send to maya on slack:[\s\S]*May I merge #12\?[\s\S]*Written by an agent/);
  await assert.rejects(answerItem(w, 'I-0002', 'reject', {}), /say why/);
  await answerItem(w, 'I-0002', 'reject', { reason: 'not now' });
  assert.deepEqual(messages(w).map((m) => m.state), ['waiting', 'rejected']);
  assert.match((await s.run('service', 'slack', '--secret-env', 'OTHER')).text, /refused: a person connects/);
  // The secret is missing here, so the yes is kept as failed and can be given again.
  await assert.rejects(answerItem(w, 'I-0001', 'approve', {}), /secret SLACK is missing/);
  assert.equal(inboxEntries(w).find((i) => i.id === 'I-0001')!.status, 'failed');
});

test('a secret in the words, a stranger and a target nobody reads are refused', async () => {
  const s = office();
  assert.match((await s.run('use ghp_abcdefghijklmnopqrstuvwx1234', '--to', 'maya', '--by', 'sam', '--yes')).text, /refused: the message carries a GitHub token/);
  assert.match((await s.run('hi', '--to', 'nobody', '--by', 'sam')).text, /nobody here is called 'nobody'/);
  assert.match((await s.run('hi', '--to', 'sam', '--by', 'sam')).text, /no chat id for a connected service/);
  assert.match((await s.run('hi', '--to', 'maya')).text, /say who you are/);
  writeFileSync(join(s.root, '.onecrew', 'delivery.json'), JSON.stringify({ version: 1, targets: [{ name: 'log', kind: 'file', path: 'log.txt' }, { name: 'team', kind: 'discord', secretEnv: 'HOOK' }], rules: [] }));
  assert.match((await s.run('hi', '--to', 'log', '--by', 'sam')).text, /which nobody reads as a message/);
  const posted: string[] = [];
  assert.equal(await messageCommand(['Release is out', '--to', 'team', '--by', 'sam', '--yes'], s.root, { ...s.desk, out: () => undefined, post: (t, text) => posted.push(`${t}: ${text}`) }), 0);
  assert.deepEqual(posted, ['team: Release is out\n\nFrom sam, sent with OneCrew OS']);
  assert.throws(() => compose({ root: s.root, home: s.home }, 'x', 'whatever'), /is not a work item/);
});

test('a service is connected by the name of its secret, never the secret', async () => {
  const s = office();
  assert.equal((await s.run('service', 'slack', '--secret-env', 'NEW_NAME')).code, 0);
  assert.equal(chatServices(s.root).slack!.secretEnv, 'NEW_NAME');
  assert.match((await s.run('service', 'slack', '--secret-env', 'xoxb-123')).text, /never the secret itself/);
  assert.match((await s.run('service', 'teams', '--secret-env', 'T')).text, /teams\.appId is missing/);
  await s.run('service', 'slack', '--remove');
  assert.equal(chatServices(s.root).slack, undefined);
});

test('the words open in the person\'s own app, and nothing is sent', async () => {
  const s = office(), opened: string[] = [], copied: string[] = [], lines: string[] = [];
  const run = (...args: string[]) => messageCommand(args, s.root, { ...s.desk, out: (l) => lines.push(l), open: (u) => opened.push(u), copy: async (t) => copied.push(t) });
  assert.equal(await run('Look & see', '--open', 'teams', '--to', 'maya'), 0);
  assert.equal(opened[0], 'https://teams.microsoft.com/l/chat/0/0?users=maya%40acme.dev&message=Look%20%26%20see');
  await run('Look', '--open', 'whatsapp', '--to', 'maya');
  assert.equal(opened[1], 'https://wa.me/9779800000001?text=Look');
  await run('Look', '--open', 'slack');
  assert.deepEqual([opened[2], copied], ['slack://open', ['Look']]);
  assert.match(lines.join('\n'), /on your clipboard[\s\S]*Nothing is sent until you press Send/);
  assert.equal(appLink('telegram', 'See\nhttps://a.example/1').url, 'https://t.me/share/url?url=https%3A%2F%2Fa.example%2F1&text=See');
  assert.equal(s.sent.length, 0);
});

test('what a person answers comes back into the Inbox of whoever wrote to them, once', async (t) => {
  const s = office(), KEY = 'signing-secret', TG = 'hook-secret';
  const h = await hubFor({ root: s.root, home: s.home, now: () => NOW }, { ONECREW_SLACK_SIGNING_SECRET: KEY, ONECREW_TELEGRAM_WEBHOOK_SECRET: TG }, async () => ({ status: 200, json: async () => ({}) }));
  t.after(() => { h.server.closeAllConnections(); h.server.close(); });
  const desk = { ...s.desk, root: s.root, hub: h.hub };
  assert.equal(await messageCommand(['Can you review #12?', '--to', 'maya', '--by', 'sam', '--yes'], s.root, { ...desk, out: () => undefined }), 0);
  const slack = (event: object, secret = KEY) => {
    const at = String(NOW / 1000), body = JSON.stringify(event);
    return fetch(`${h.origin}/hooks/slack`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-slack-request-timestamp': at, 'x-slack-signature': `v0=${createHmac('sha256', secret).update(`v0:${at}:${body}`).digest('hex')}` }, body });
  };
  const said = (user: string, text: string, id: string, more: object = {}) => ({ type: 'event_callback', event_id: id, event: { type: 'message', channel_type: 'im', user, text, ...more } });
  assert.deepEqual(await (await slack({ type: 'url_verification', challenge: 'abc123' })).json(), { challenge: 'abc123' });
  assert.equal((await slack(said('U0MAYA000', 'Yes', 'E0'), 'other')).status, 401);
  await slack(said('U0MAYA000', 'Yes, after lunch &amp; coffee', 'E1'));
  await slack(said('U0MAYA000', 'Yes, after lunch &amp; coffee', 'E1'));
  await slack(said('U0MAYA000', 'a bot', 'E2', { bot_id: 'B1' }));
  await slack(said('U0STRANGER', 'hello', 'E3'));
  await fetch(`${h.origin}/hooks/telegram`, { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': TG }, body: JSON.stringify({ update_id: 5, message: { text: 'Done', from: { id: 777001 }, chat: { id: 777001, type: 'private' } } }) });
  assert.deepEqual((await takeReplies(desk)).map((r) => [r.from, r.via, r.words, r.message]), [['maya', 'slack', 'Yes, after lunch & coffee', 'M-1'], ['maya', 'telegram', 'Done', 'M-1']]);
  assert.deepEqual(await takeReplies(desk), [], 'the hub keeps nothing that was fetched');
  const item = inboxEntries({ root: s.root, home: s.home }).find((i) => i.title.startsWith('maya answered on slack'))!;
  assert.deepEqual(item.text, ['Yes, after lunch & coffee', 'Your message M-1: Can you review #12?', 'Answer with: onecrew message "<text>" --to maya']);
});
