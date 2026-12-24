/** Approving a post from WhatsApp: a template first, the post once the person writes, and a press that counts once (#387). */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { chat } from './fixtures/social-chat.ts';

const APP_SECRET = 'app-secret', TOKEN = 'EAAtoken', OLIVE = '9779800000001', SAM = '9779800000002';
const start = (o: Partial<Parameters<typeof chat>[0]> = {}) => chat({ ask: { whatsapp: { secretEnv: 'WA_TOKEN', phoneId: '123456789', template: 'post_waits', lang: 'en_US' } }, contacts: { olive: { whatsapp: `+${OLIVE}` }, sam: { whatsapp: `+${SAM}` } }, env: { WA_TOKEN: TOKEN, ONECREW_WHATSAPP_APP_SECRET: APP_SECRET, ONECREW_WHATSAPP_VERIFY_TOKEN: 'our-word' }, reply: () => ({ status: 200, body: { messages: [{ id: 'wamid.1' }] } }), ...o });
type S = Awaited<ReturnType<typeof start>>;
const say = (s: S, messages: object[], secret = APP_SECRET) => {
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', messages } }] }] });
  return s.hook('whatsapp', { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` }, body);
};
const words = (from: string, body: string) => ({ from, id: 'wamid.2', type: 'text', text: { body } });
type Buttons = { action: { buttons: { reply: { id: string; title: string } }[] } };
const buttonsOf = (s: S) => (s.sent.findLast((c) => c.json.type === 'interactive')!.json.interactive as Buttons).action.buttons.map((b) => b.reply);
const tap = (s: S, from: string, n: number) => ({ from, id: 'wamid.3', type: 'interactive', interactive: { type: 'button_reply', button_reply: buttonsOf(s)[n]! } });

test('someone who has not written gets the approved template once, and the post after they write', async (t) => {
  const s = await start();
  t.after(s.close);
  await s.tick();
  await s.tick();
  assert.equal(s.sent.length, 1, 'the template is sent once');
  assert.equal(s.sent[0]!.url, 'https://graph.facebook.com/v26.0/123456789/messages');
  assert.deepEqual([s.sent[0]!.json.type, s.sent[0]!.json.to], ['template', OLIVE]);
  assert.ok(!s.sent[0]!.body.includes('finish in seconds'), 'the template carries the topic, not the post');
  await say(s, [words(SAM, 'hello')]);
  await s.tick();
  assert.equal(s.sent.length, 1, 'another person writing opens nothing for olive');
  await say(s, [words(OLIVE, 'ok, show me')]);
  await s.tick();
  assert.deepEqual(s.sent.slice(1).map((c) => c.json.type), ['text', 'interactive']);
  assert.match(s.sent[1]!.body, /Exports now finish in seconds/);
  assert.ok(buttonsOf(s).every((b) => b.title.length <= 20));
});

async function open(o: Partial<Parameters<typeof chat>[0]> = {}): Promise<S> { const s = await start(o); await s.tick(); await say(s, [words(OLIVE, 'hi')]); await s.tick(); return s; }

test('a mapped approver approves once, and is told', async (t) => {
  const s = await open();
  t.after(s.close);
  await say(s, [tap(s, OLIVE, 0), tap(s, OLIVE, 0)]);
  await say(s, [tap(s, OLIVE, 0)]);
  assert.deepEqual((await s.tick()).answered, ['P-1: approve by olive']);
  assert.deepEqual(s.store.post('P-1').approvals.map((a) => [a.by, a.via]), [['olive', 'whatsapp']]);
  assert.match(s.sent.at(-1)!.body, /your answer to P-1 counts/);
  assert.deepEqual((await s.tick()).answered, []);
});

test('the words for a change or a rejection are the next message', async (t) => {
  const s = await open();
  t.after(s.close);
  await say(s, [tap(s, OLIVE, 2)]);
  assert.deepEqual((await s.tick()).answered, [], 'a press alone is not an answer yet');
  await say(s, [words(OLIVE, 'Wrong week')]);
  assert.deepEqual((await s.tick()).answered, ['P-1: reject by olive']);
  assert.equal(s.store.post('P-1').state, 'rejected');
});

test('a wrong signature, an unmapped number and someone who may not approve count for nothing', async (t) => {
  const s = await open();
  t.after(s.close);
  assert.equal((await say(s, [tap(s, OLIVE, 0)], 'other')).status, 401);
  await say(s, [tap(s, '15550001111', 0)]);
  await say(s, [tap(s, SAM, 0)]);
  await s.tick();
  assert.equal(s.store.post('P-1').state, 'waiting');
  assert.deepEqual(s.audit(), ['unknown refused', 'whatsapp +15550001111 refused', 'sam refused']);
});

test('the address answers Meta\'s check only for the word that was set', async (t) => {
  const s = await start();
  t.after(s.close);
  const check = (word: string) => fetch(`${s.origin}/hooks/whatsapp?hub.mode=subscribe&hub.challenge=1158201444&hub.verify_token=${word}`);
  const r = await check('our-word');
  assert.deepEqual([r.status, await r.text()], [200, '1158201444']);
  assert.equal((await check('guess')).status, 404);
});

test('settings without the number or the template are refused', async (t) => {
  const s = await start({ ask: { whatsapp: { secretEnv: 'WA_TOKEN' } } });
  t.after(s.close);
  await assert.rejects(s.tick(), /whatsapp\.phoneId/);
});
