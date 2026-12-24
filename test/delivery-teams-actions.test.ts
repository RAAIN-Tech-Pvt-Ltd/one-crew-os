/** Approving a post from a Teams card, with Microsoft's own token on the request (#387). */
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { chat } from './fixtures/social-chat.ts';

const APP = '11111111-2222-3333-4444-555555555555', TENANT = '99999999-2222-3333-4444-555555555555', MAYA = 'aaaaaaaa-2222-3333-4444-555555555555', SAM = 'bbbbbbbb-2222-3333-4444-555555555555';
const SERVICE = 'https://smba.trafficmanager.net/amer/';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwks = (endorsements: string[]) => ({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', endorsements }] });
const b64 = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url');
const token = (now: number, o: { claims?: object; head?: object; key?: typeof privateKey } = {}): string => {
  const body = `${b64({ alg: 'RS256', kid: 'k1', typ: 'JWT', ...o.head })}.${b64({ iss: 'https://api.botframework.com', aud: APP, nbf: now / 1000 - 5, exp: now / 1000 + 600, serviceurl: SERVICE, ...o.claims })}`;
  return `${body}.${sign('RSA-SHA256', Buffer.from(body), o.key ?? privateKey).toString('base64url')}`;
};
const answers = (url: string) => (url.includes('/oauth2/') ? { status: 200, body: { access_token: 'bot-token', expires_in: 3600 } } : { status: 200, body: { id: 'a:chat/1' } });
const start = (o: Partial<Parameters<typeof chat>[0]> = {}) => chat({ ask: { teams: { secretEnv: 'TEAMS_SECRET', appId: APP, tenantId: TENANT } }, contacts: { maya: { teams: MAYA }, sam: { teams: SAM } }, env: { TEAMS_SECRET: 'client-secret', ONECREW_TEAMS_APP_ID: APP }, reply: answers, hubGet: () => jwks(['msteams']), ...o });
type S = Awaited<ReturnType<typeof start>>;
type Card = { body: { type: string; text?: string; id?: string }[]; actions?: { type: string; verb: string; data: { key: string } }[] };
const cardOf = (s: S): Card => (s.sent.find((c) => c.url.endsWith('/activities'))!.json.attachments as { content: Card }[])[0]!.content;
const press = async (s: S, user: string, verb: string, o: Parameters<typeof token>[1] & { words?: string; bearer?: string; activity?: object } = {}) => {
  const activity = { type: 'invoke', name: 'adaptiveCard/action', channelId: 'msteams', serviceUrl: SERVICE, from: { id: '29:x', name: 'Maya', aadObjectId: user }, value: { action: { type: 'Action.Execute', verb: `post_${verb}`, data: { key: cardOf(s).actions![0]!.data.key, ...(o.words ? { words: o.words } : {}) } }, trigger: 'manual' }, ...o.activity };
  const r = await s.hook('teams', { 'content-type': 'application/json', authorization: `Bearer ${o.bearer ?? token(s.now(), o)}` }, JSON.stringify(activity));
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};

test('the approver gets a card in a chat of their own, and their press approves once', async (t) => {
  const s = await start();
  t.after(s.close);
  assert.deepEqual((await s.tick()).asked, ['P-1 (maya on teams)']);
  assert.deepEqual(s.sent.map((c) => c.url), [`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`, 'https://smba.trafficmanager.net/teams/v3/conversations', 'https://smba.trafficmanager.net/teams/v3/conversations/a%3Achat%2F1/activities']);
  assert.deepEqual(s.sent[1]!.json.members, [{ id: MAYA }]);
  const card = cardOf(s);
  assert.match(card.body.map((b) => b.text).join('\n'), /x:acme[\s\S]*Exports now finish in seconds[\s\S]*linkedin:acme/);
  assert.deepEqual(card.actions!.map((a) => [a.type, a.verb]), [['Action.Execute', 'post_approve'], ['Action.Execute', 'post_change'], ['Action.Execute', 'post_reject']]);
  const r = await press(s, MAYA.toUpperCase(), 'approve');
  assert.deepEqual([r.status, r.body.statusCode, r.body.type], [200, 200, 'application/vnd.microsoft.activity.message']);
  assert.match(String(r.body.value), /Taken: approved/);
  assert.match(String((await press(s, MAYA, 'approve')).body.value), /already answered/);
  await s.tick();
  assert.deepEqual(s.store.post('P-1').approvals.map((a) => [a.by, a.via]), [['maya', 'teams']]);
});

test('a user nobody mapped, or who may not approve, does not approve', async (t) => {
  const s = await start();
  t.after(s.close);
  await s.tick();
  assert.match(String((await press(s, 'cccccccc-2222-3333-4444-555555555555', 'approve')).body.value), /not linked to a person/);
  assert.match(String((await press(s, SAM, 'approve')).body.value), /not one of the people/);
  assert.match(String((await press(s, MAYA, 'reject')).body.value), /say why/);
  await s.tick();
  assert.equal(s.store.post('P-1').state, 'waiting');
  assert.match(String((await press(s, MAYA, 'reject', { words: 'Not this month' })).body.value), /Taken: rejected/);
  await s.tick();
  assert.equal(s.store.post('P-1').state, 'rejected');
});

test('only a token Microsoft signed for this bot and this request is taken', async (t) => {
  const s = await start();
  t.after(s.close);
  await s.tick();
  const now = s.now() / 1000;
  const bad: [string, Parameters<typeof press>[3]][] = [
    ['another key', { key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey }],
    ['another bot', { claims: { aud: TENANT } }], ['another issuer', { claims: { iss: 'https://sts.windows.net/x/' } }],
    ['expired', { claims: { nbf: now - 9000, exp: now - 600 } }], ['not valid yet', { claims: { nbf: now + 900 } }],
    ['another service address', { claims: { serviceurl: 'https://evil.example' } }], ['no service address', { claims: { serviceurl: undefined }, activity: { serviceUrl: undefined } }],
    ['another channel', { activity: { channelId: 'webchat' } }], ['an unknown key id', { head: { kid: 'k2' } }], ['no signature', { head: { alg: 'none' } }], ['nonsense', { bearer: 'x' }], ['nothing', { bearer: '' }],
  ];
  for (const [why, o] of bad) assert.equal((await press(s, MAYA, 'approve', o)).status, 401, why);
  await s.tick();
  assert.equal(s.store.post('P-1').state, 'waiting');
});

test('a key Microsoft did not endorse for Teams is refused', async (t) => {
  const s = await start({ hubGet: () => jwks(['webchat']) });
  t.after(s.close);
  await s.tick();
  assert.equal((await press(s, MAYA, 'approve')).status, 401);
});

test('words in a post show as written, never as a link', async (t) => {
  const s = await start({ social: { plan: { accounts: ['linkedin:acme'] }, replies: ['{"posts":[{"account":"linkedin:acme","text":"[Read](x) *this*"}],"facts":[1],"alt":"x"}'] } });
  t.after(s.close);
  await s.tick();
  assert.ok(cardOf(s).body.some((b) => b.text === '\\[Read\\](x) \\*this\\*'));
});
