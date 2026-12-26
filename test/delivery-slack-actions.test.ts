/** Approving a post from Slack: the whole post to the approvers only, and a press that is theirs. */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { slackSigned } from '../src/core/hub/chat.ts';
import { latest } from '../src/core/social/types.ts';
import { chat, HUB, owned } from './fixtures/social-chat.ts';

const SECRET = 'signing-secret', TOKEN = ['xoxb', 'test-token'].join('-');
const slackReply = (url: string) => (url.endsWith('chat.postMessage') ? { status: 200, body: { ok: true, channel: 'D1', ts: '1.2' } } : undefined);
const start = (o: Partial<Parameters<typeof chat>[0]> = {}) => chat({ ask: { slack: { secretEnv: 'SLACK_BOT' } }, contacts: { maya: { slack: 'U0MAYA000' }, sam: { slack: 'U0SAM0000' } }, env: { SLACK_BOT: TOKEN, ONECREW_SLACK_SIGNING_SECRET: SECRET }, reply: slackReply, ...o });
type S = Awaited<ReturnType<typeof start>>;
type Block = { type: string; elements?: { action_id?: string; value?: string }[]; text?: { text: string } };
const keyOf = (s: S): string => (s.sent[0]!.json.blocks as Block[]).find((b) => b.type === 'actions')!.elements![0]!.value!;
const press = (s: S, user: string, action: string, o: { words?: string; secret?: string; at?: number; key?: string } = {}) => {
  const at = String(Math.floor((o.at ?? s.now()) / 1000));
  const payload = { type: 'block_actions', user: { id: user, name: 'maya' }, response_url: 'https://hooks.slack.com/actions/T/1/x', actions: [{ action_id: `post_${action}`, value: o.key ?? keyOf(s) }], state: { values: { post_words: { post_words: { type: 'plain_text_input', value: o.words ?? null } } } } };
  const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
  return s.hook('slack', { 'content-type': 'application/x-www-form-urlencoded', 'x-slack-request-timestamp': at, 'x-slack-signature': `v0=${createHmac('sha256', o.secret ?? SECRET).update(`v0:${at}:${body}`).digest('hex')}` }, body);
};

test('the whole post goes to the approvers with a Slack id, once, and nobody else', async (t) => {
  const s = await start();
  t.after(s.close);
  const r = await s.tick();
  // Maya leads a department; sam is an employee, and the other approvers have no Slack id.
  assert.deepEqual(r.asked, ['P-1 (maya on slack)']);
  assert.deepEqual(s.sent.map((c) => [c.url, c.json.channel]), [['https://slack.com/api/chat.postMessage', 'U0MAYA000']]);
  assert.equal(s.sent[0]!.headers.authorization, `Bearer ${TOKEN}`);
  for (const part of ['Exports now finish in seconds.', 'x:acme', 'linkedin:acme', 'The new export']) assert.ok(s.sent[0]!.body.includes(part), part);
  await s.tick();
  assert.equal(s.sent.length, 1, 'the same version is not sent twice');
});

test('a press by the approver approves the version they were sent', async (t) => {
  const s = await start();
  t.after(s.close);
  await s.tick();
  assert.equal((await press(s, 'U0MAYA000', 'approve')).status, 200);
  assert.match(String(s.toPerson[0]!.json.text), /Taken: approved/);
  assert.deepEqual((await s.tick()).answered, ['P-1: approve by maya']);
  const p = s.store.post('P-1');
  assert.equal(p.state, 'approved');
  assert.deepEqual(p.approvals.map((a) => [a.by, a.via, a.hash]), [['maya', 'slack', latest(p)!.hash]]);
  assert.deepEqual(s.audit(), ['maya ok']);
  await press(s, 'U0MAYA000', 'reject', { words: 'no' });
  assert.match(String(s.toPerson[1]!.json.text), /already answered: approved/);
  assert.deepEqual((await s.tick()).answered, []);
});

test('a request with a wrong signature or an old one is refused', async (t) => {
  const s = await start();
  t.after(s.close);
  await s.tick();
  assert.equal((await press(s, 'U0MAYA000', 'approve', { secret: 'other' })).status, 401);
  assert.equal((await press(s, 'U0MAYA000', 'approve', { at: s.now() - 10 * 60_000 })).status, 401, 'a request played back later');
  await s.tick();
  assert.equal(s.store.post('P-1').state, 'waiting');
  assert.deepEqual(s.audit(), ['unknown refused', 'unknown refused']);
});

test('the example in Slack\'s own documentation verifies', () => {
  const body = 'token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c';
  const h = { 'x-slack-request-timestamp': '1531420618', 'x-slack-signature': 'v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503' };
  assert.equal(slackSigned('8f742231b10e8888abcd99yyyzzz85a5', h, body, 1531420618_000), true);
  assert.equal(slackSigned('8f742231b10e8888abcd99yyyzzz85a5', h, `${body}x`, 1531420618_000), false);
});

test('a Slack user who is not in the registry, or may not approve, counts for nothing', async (t) => {
  const s = await start();
  t.after(s.close);
  await s.tick();
  await press(s, 'U0STRANGER', 'approve');
  assert.match(String(s.toPerson[0]!.json.text), /not linked to a person/);
  await press(s, 'U0SAM0000', 'approve');
  assert.match(String(s.toPerson[1]!.json.text), /not one of the people who may approve/);
  await press(s, 'U0MAYA000', 'approve', { key: 'A'.repeat(22) });
  assert.deepEqual((await s.tick()).answered, []);
  assert.equal(s.store.post('P-1').state, 'waiting');
  assert.deepEqual(s.audit(), ['slack U0STRANGER refused', 'sam refused', 'maya refused']);
});

test('asking for a change needs words, and makes a version that is asked about again', async (t) => {
  const s = await start({ social: { replies: ['{"posts":[{"account":"x:acme","text":"Exports now finish in seconds."},{"account":"linkedin:acme","text":"Exports now finish in seconds."}],"facts":[1],"alt":"x"}', '{"posts":[{"account":"x:acme","text":"Exports are quick."},{"account":"linkedin:acme","text":"Exports are quick."}],"facts":[1],"alt":"x"}'] } });
  t.after(s.close);
  owned(s);
  await s.tick();
  await press(s, 'U0MAYA000', 'change');
  assert.match(String(s.toPerson[0]!.json.text), /say what to change/);
  await press(s, 'U0MAYA000', 'change', { words: 'Shorter, please' });
  const r = await s.tick();
  assert.deepEqual(r.answered, ['P-1: change by maya']);
  assert.match(s.prompts.at(-1)!, /Shorter, please/);
  assert.deepEqual(r.asked, ['P-1 (maya on slack)'], 'the new version goes out');
  assert.ok(s.sent.at(-1)!.body.includes('Exports are quick.'));
});

test('an answer to a version that changed meanwhile is refused here too', async (t) => {
  const s = await start();
  t.after(s.close);
  await s.tick();
  await press(s, 'U0MAYA000', 'approve');
  s.store.changePost('P-1', (p) => ({ ...p, versions: [...p.versions, { ...latest(p)!, n: 2, hash: 'f'.repeat(64) }] }), s.now());
  const r = await s.tick();
  assert.match(r.answered.join(), /changed since/);
  assert.equal(s.store.post('P-1').state, 'waiting');
});

test('without a hub the post is still sent, with where to answer in place of buttons', async (t) => {
  const s = await start({ hub: false });
  t.after(s.close);
  await s.tick();
  assert.ok(!(s.sent[0]!.json.blocks as Block[]).some((b) => b.type === 'actions' || b.type === 'input'));
  assert.match(s.sent[0]!.body, /onecrew social approve P-1/);
  assert.ok(!s.sent[0]!.body.includes(HUB));
});

test('a failed send is tried again, without the secret in the record, and stops after five', async (t) => {
  const s = await start({ reply: () => ({ status: 200, body: { ok: false, error: `bad ${TOKEN}` } }) });
  t.after(s.close);
  for (let i = 0; i < 7; i++) await s.tick();
  assert.equal(s.sent.length, 5);
  assert.match(JSON.stringify(s.store.post('P-1').history), /not sent to maya on slack: Slack answered 200/);
  assert.ok(!JSON.stringify(s.store.post('P-1')).includes(TOKEN));
});

test('the address does not exist until its secret is set', async (t) => {
  const s = await start({ env: { SLACK_BOT: TOKEN } });
  t.after(s.close);
  await s.tick();
  assert.equal((await press(s, 'U0MAYA000', 'approve')).status, 404);
  assert.equal((await s.hook('pager', {}, '')).status, 404);
});
