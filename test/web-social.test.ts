/** Social accounts on the Connections page: what the terminal does, from the browser (#388). */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { socialPageApi } from '../src/web/social-page.ts';
import { memorySecrets } from './fixtures/secrets.ts';
import { people, social } from './fixtures/social.ts';

function setup(redirect: string) {
  const s = social();
  mkdirSync(join(s.root, '.onecrew'), { recursive: true });
  writeFileSync(join(s.root, '.onecrew', 'social.json'), JSON.stringify({ version: 1, apps: { x: { clientId: 'x-app', redirect } } }));
  const page = socialPageApi({ root: s.root, home: s.home, now: s.now, secrets: memorySecrets(), env: {}, fetch: async (url) => new Response(JSON.stringify(url.endsWith('/token') ? { access_token: 'a', refresh_token: 'r', expires_in: 7200 } : url.endsWith('/me') ? { data: { id: '1', username: 'acme' } } : {})) });
  type Seen = { accounts: { id: string; label: string; plans: number }[]; platforms: { platform: string; ready: boolean; missing?: string }[]; asksWho: boolean; going?: { account: string; error?: string } };
  const read = async () => (await page.endpoints['social-accounts']!(new URLSearchParams())) as Seen;
  const act = async (name: string, body: object) => (await page.actions[name]!.run(body as Record<string, unknown>)) as { url: string; returns: boolean; said: string };
  const back = (url: string, code = 'c') => `${redirect}?code=${code}&state=${new URL(url).searchParams.get('state')}`;
  return { ...s, page, read, act, back };
}

test('a sign-in started on the page comes back to this computer and the account is there', async (t) => {
  const s = setup('http://127.0.0.1:18916/callback');
  t.after(() => s.store.close());
  const first = await s.read();
  assert.deepEqual([first.accounts, first.asksWho], [[], false]);
  assert.deepEqual(first.platforms.filter((p) => p.ready).map((p) => p.platform), ['x']);
  assert.match(first.platforms.find((p) => p.platform === 'linkedin')!.missing!, /Register one at/);
  const r = await s.act('social-connect', { account: 'x:acme' });
  assert.equal((await s.read()).going?.account, 'x:acme');
  assert.match(await (await fetch(s.back(r.url))).text(), /x:acme is connected to @acme/);
  await new Promise((ok) => setTimeout(ok, 20));
  const after = await s.read();
  assert.deepEqual([after.accounts.map((a) => [a.id, a.label, a.plans]), after.going], [[['x:acme', '@acme', 1]], undefined]);
  assert.ok(!JSON.stringify(after).includes('"r"'));
  assert.equal(s.page.actions['social-disconnect']!.confirm, true);
  await s.act('social-disconnect', { account: 'x:acme' });
  assert.deepEqual((await s.read()).accounts, []);
});

test('an app that returns to another address is finished by pasting it, and a company needs an approver', async (t) => {
  const s = setup('https://acme.dev/oauth');
  t.after(() => s.store.close());
  people(s.root);
  await assert.rejects(s.act('social-connect', { account: 'x:acme' }), /say who you are/);
  await assert.rejects(s.act('social-connect', { account: 'x:acme', by: 'sam' }), /sam is employee/);
  const r = await s.act('social-connect', { account: 'x:acme', by: 'maya' });
  assert.equal(r.returns, false);
  await assert.rejects(s.act('social-finish', { address: 'https://acme.dev/oauth?code=c&state=x' }), /does not belong/);
  assert.match((await s.act('social-finish', { address: s.back(r.url) })).said, /connected to @acme/);
  await assert.rejects(s.act('social-disconnect', { account: 'x:acme', by: 'audrey' }), /audrey is auditor/);
});

test('on a company server the app is given on the page, the platform comes back to the server, and the person signed in answers', async (t) => {
  const s = social();
  t.after(() => s.store.close());
  people(s.root);
  const secrets = memorySecrets();
  const desk = (me: string) => socialPageApi({ root: s.root, home: s.home, now: s.now, secrets, env: {}, me, origin: 'https://crew.acme.test', fetch: async (url) => new Response(JSON.stringify(url.endsWith('/token') ? { access_token: 'a', refresh_token: 'r', expires_in: 7200 } : { data: { id: '7', username: 'acme' } })) });
  const maya = desk('maya'), sam = desk('sam');
  type Seen = { platforms: { platform: string; ready: boolean; redirect: string; register: string }[]; asksWho: boolean };
  const seen = (await maya.endpoints['social-accounts']!(new URLSearchParams())) as Seen;
  assert.equal(seen.asksWho, false, 'the server knows who is signed in');
  assert.ok(seen.platforms.every((p) => p.redirect === 'https://crew.acme.test/connect/social' && !p.register.includes('desktop')));
  await assert.rejects(async () => sam.actions['social-app']!.run({ platform: 'linkedin', clientId: 'li-app', clientSecret: 'li-secret' }), /sam is employee/);
  await assert.rejects(async () => maya.actions['social-app']!.run({ platform: 'linkedin', clientId: 'li-app' }), /client secret is missing/);
  await maya.actions['social-app']!.run({ platform: 'linkedin', clientId: 'li-app', clientSecret: 'li-secret' });
  assert.ok(!readFileSync(join(s.root, '.onecrew', 'social.json'), 'utf8').includes('li-secret'), 'the secret is never in the settings');
  await maya.actions['social-app']!.run({ platform: 'x', clientId: 'x-app' });
  const go = (await maya.actions['social-connect']!.run({ account: 'x:acme', by: 'someone-else' })) as { url: string; returns: boolean };
  assert.equal(go.returns, true, 'nobody has to paste an address');
  const back = `https://crew.acme.test/connect/social?code=c&state=${new URL(go.url).searchParams.get('state')}`;
  await assert.rejects(async () => sam.actions['social-finish']!.run({ address: back }), /someone else started/);
  assert.match(((await maya.actions['social-finish']!.run({ address: back })) as { said: string }).said, /connected to @acme/);
});
