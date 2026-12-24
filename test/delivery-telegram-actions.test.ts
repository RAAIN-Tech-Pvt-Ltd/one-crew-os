/** Approving a post from Telegram: a press approves once, a repeat does nothing (#386). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chat } from './fixtures/social-chat.ts';

const SECRET = 'hook-secret', TOKEN = '123:telegram-token';
const start = (o: Partial<Parameters<typeof chat>[0]> = {}) => chat({ ask: { telegram: { secretEnv: 'TG_BOT' } }, contacts: { olive: { telegram: '777001' }, sam: { telegram: '777002' } }, env: { TG_BOT: TOKEN, ONECREW_TELEGRAM_WEBHOOK_SECRET: SECRET }, ...o });
type S = Awaited<ReturnType<typeof start>>;
type Keys = { inline_keyboard: { text: string; callback_data: string }[][] };
const keyOf = (s: S): string => (s.sent.at(-1)!.json.reply_markup as Keys).inline_keyboard[0]![0]!.callback_data.split(':')[1]!;
const post = async (s: S, update: object, secret = SECRET) => { const r = await s.hook('telegram', { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret }, JSON.stringify(update)); return { status: r.status, body: (await r.json()) as Record<string, unknown> }; };
const press = (s: S, user: number, action: string, o: { secret?: string; group?: boolean } = {}) => post(s, { update_id: 1, callback_query: { id: 'cb1', from: { id: user }, data: `${action}:${keyOf(s)}`, message: { message_id: 5, chat: { id: user, type: o.group ? 'group' : 'private' } } } }, o.secret);

test('a press approves the post once; pressing again does nothing', async (t) => {
  const s = await start();
  t.after(s.close);
  assert.deepEqual((await s.tick()).asked, ['P-1 (olive on telegram)']);
  assert.equal(s.sent[0]!.url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
  assert.equal(s.sent[0]!.json.chat_id, '777001');
  assert.match(String(s.sent[0]!.json.text), /Exports now finish in seconds\.[\s\S]*linkedin:acme/);
  const buttons = (s.sent[0]!.json.reply_markup as Keys).inline_keyboard.flat();
  assert.deepEqual(buttons.map((b) => b.text), ['Approve', 'Ask for a change', 'Reject']);
  assert.ok(buttons.every((b) => Buffer.byteLength(b.callback_data) <= 64), 'Telegram takes 64 bytes');
  const first = await press(s, 777001, 'approve');
  assert.deepEqual([first.body.method, first.body.callback_query_id], ['answerCallbackQuery', 'cb1']);
  assert.match(String(first.body.text), /Taken: approved/);
  assert.match(String((await press(s, 777001, 'approve')).body.text), /already answered/);
  await s.tick();
  assert.match(String((await press(s, 777001, 'approve')).body.text), /already answered/);
  await s.tick();
  const p = s.store.post('P-1');
  assert.equal(p.state, 'approved');
  assert.deepEqual(p.approvals.map((a) => [a.by, a.via]), [['olive', 'telegram']]);
});

test('a wrong secret, a stranger and a group chat count for nothing', async (t) => {
  const s = await start();
  t.after(s.close);
  await s.tick();
  assert.equal((await press(s, 777001, 'approve', { secret: 'no' })).status, 401);
  assert.match(String((await press(s, 999, 'approve')).body.text), /not linked to a person/);
  assert.match(String((await press(s, 777002, 'approve')).body.text), /not one of the people/);
  assert.deepEqual((await press(s, 777001, 'approve', { group: true })).body, {});
  await s.tick();
  assert.equal(s.store.post('P-1').state, 'waiting');
  assert.deepEqual(s.audit(), ['unknown refused', 'telegram 999 refused', 'sam refused']);
});

test('a rejection asks for the reason, and the reply to that question is the answer', async (t) => {
  const s = await start();
  t.after(s.close);
  await s.tick();
  const asked = (await press(s, 777001, 'reject')).body;
  assert.deepEqual([asked.method, asked.reply_markup], ['sendMessage', { force_reply: true }]);
  const reply = (from: number, isBot: boolean) => post(s, { message: { from: { id: from }, chat: { id: from, type: 'private' }, text: 'We are not announcing this', reply_to_message: { from: { is_bot: isBot }, text: asked.text } } });
  assert.deepEqual((await reply(777001, false)).body, {}, 'a question a person typed themselves is not ours');
  assert.match(String((await reply(777001, true)).body.text), /Taken: rejected/);
  assert.deepEqual((await s.tick()).answered, ['P-1: reject by olive']);
  assert.equal(s.store.post('P-1').state, 'rejected');
});

test('a post longer than one message is cut, with the buttons after the last piece', async (t) => {
  const long = Array.from({ length: 60 }, (_, i) => `Line ${i} says what the export does and why it is quick.`).join('\n').slice(0, 2900);
  const s = await start({ social: { plan: { accounts: ['linkedin:acme', 'linkedin:other'] }, replies: [JSON.stringify({ posts: ['linkedin:acme', 'linkedin:other'].map((account) => ({ account, text: long })), facts: [1], alt: 'x' })] } });
  t.after(s.close);
  await s.tick();
  assert.equal(s.sent.length, 2);
  assert.ok(s.sent.every((c) => String(c.json.text).length <= 4096));
  assert.deepEqual(s.sent.map((c) => 'reply_markup' in c.json), [false, true]);
});
