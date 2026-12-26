// The accounts tests sign in with: kept in the secret store by place, named in the settings, and shown to nobody.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { accountSecrets, accountStates, accountValues, codeAt, removeAccount, setAccount, type Desk } from '../src/core/qa/accounts.ts';
import { openApi } from '../src/core/qa/api.ts';
import { qaCommand } from '../src/core/qa/cli.ts';
import { inEnvironment, qaSettings } from '../src/core/qa/settings.ts';
import type { SecretStore } from '../src/core/storage/types.ts';
import { qaPageApi } from '../src/web/qa-page.ts';

// The example of RFC 6238, appendix B, as a site would show it.
const SETUP = 'GEZD GNBV GY3T QOJQ GEZD GNBV GY3T QOJQ';
function desk(projects: object = { shop: { url: 'http://localhost:3000', environments: { staging: { url: 'https://staging.shop.test' } } } }): Desk & { kept: Map<string, string>; reads: string[]; file: () => any } {
  const root = mkdtempSync(join(tmpdir(), 'qa-acc-')), kept = new Map<string, string>(), reads: string[] = [];
  mkdirSync(join(root, '.onecrew')); writeFileSync(join(root, '.onecrew', 'qa.json'), JSON.stringify({ version: 1, projects }));
  const secrets: SecretStore = { id: 'keychain', get: (n) => { reads.push(n); return kept.get(n); }, set: (n, v) => { assert.match(n, /^[A-Za-z0-9._-]{1,110}$/); kept.set(n, v); }, delete: (n) => { kept.delete(n); } };
  return { root, home: join(root, 'home'), env: {}, secrets, kept, reads, file: () => JSON.parse(readFileSync(join(root, '.onecrew', 'qa.json'), 'utf8')) };
}
const values = (d: Desk, on?: string): Record<string, string> => { const s = qaSettings(d.root), p = (on ? inEnvironment(s, on) : s).projects.shop!; return accountSecrets(p, accountValues(d, 'shop', p)); };

test('an authenticator gives the code of the moment, from the key or the whole address, and refuses what is no key', () => {
  assert.deepEqual([59, 1111111109, 1234567890, 20000000000].map((t) => codeAt(SETUP, t * 1000)), ['287082', '081804', '005924', '353130']);
  assert.equal(codeAt('otpauth://totp/Shop:user?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8&period=30&algorithm=SHA1', 59_000), '94287082');
  for (const wrong of ['123456', 'hunter2', 'otpauth://totp/x?secret=', `${SETUP}!`, 'otpauth://hotp/x?secret=GEZDGNBVGY3TQOJQ']) assert.throws(() => codeAt(wrong), /setup key: it is the long text/);
});

test('a value is kept by project and environment, only its variable is written in the settings, and the environment wins', () => {
  const d = desk();
  assert.match(setAccount(d, { who: 'user' }, { email: 'a@shop.test', password: 'hunter2', authenticator: '' }), /^The email and password of user are kept for shop, in this computer's secret store$/);
  assert.deepEqual(d.file().projects.shop.accounts, { user: { email: 'QA_USER_EMAIL', password: 'QA_USER_PASSWORD' } });
  assert.doesNotMatch(JSON.stringify(d.file()), /hunter2/);
  setAccount(d, { who: 'user', on: 'staging' }, { password: 'other' });
  assert.deepEqual([values(d), values(d, 'staging')], [{ USER_EMAIL: 'a@shop.test', USER_PASSWORD: 'hunter2' }, { USER_EMAIL: 'a@shop.test', USER_PASSWORD: 'other' }]);
  d.env.QA_USER_PASSWORD = 'given';
  assert.equal(values(d).USER_PASSWORD, 'given');
  delete d.env.QA_USER_PASSWORD;
  d.reads.length = 0;
  assert.deepEqual(accountStates(d).map((a) => [a.on, a.fields.map((f) => f.from)]), [[undefined, ['here', 'here']], ['staging', ['here', 'here']]]);
  assert.deepEqual(d.reads, [], 'a page that says what is set opens no secret');

  assert.match(removeAccount(d, { who: 'user', on: 'staging' }), /uses the values of shop's own app on staging again/);
  assert.equal(values(d, 'staging').USER_PASSWORD, 'hunter2');
  assert.throws(() => removeAccount(d, { who: 'user', on: 'staging' }), /has no values of its own on staging/);
  removeAccount(d, { who: 'user' });
  assert.deepEqual([d.kept.size, d.file().projects.shop.accounts], [0, undefined]);
});

test('an environment with accounts of its own keeps them apart, and what is wrong is said before anything is kept', () => {
  const d = desk({ shop: { url: 'http://localhost:3000', accounts: { user: { password: 'QA_LOCAL' } }, environments: { staging: { url: 'https://staging.shop.test', accounts: { user: { password: 'QA_STAGING' } } } } } });
  setAccount(d, { who: 'admin', on: 'staging' }, { password: 'x1y2' });
  assert.deepEqual([Object.keys(d.file().projects.shop.accounts), Object.keys(d.file().projects.shop.environments.staging.accounts)], [['user'], ['user', 'admin']]);
  assert.throws(() => values(d, 'staging'), /no value for user\.password \(QA_STAGING\)\. Set it on the Tests page, with onecrew qa account set user\.password --on staging, or in the environment/);
  const size = d.kept.size;
  assert.throws(() => setAccount(d, { who: 'user' }, { password: 'p', authenticator: '123456' }), /setup key/);
  assert.throws(() => setAccount(d, { who: 'two words' }, { password: 'p' }), /one word/);
  assert.throws(() => setAccount(d, { who: 'user', on: 'prod' }, { password: 'p' }), /no environment 'prod' \(staging are there\)/);
  assert.throws(() => setAccount(d, { who: 'user' }, { password: ' ' }), /at least one value/);
  assert.equal(d.kept.size, size);
});

test('the command keeps what is typed unseen and the page takes one form; neither shows a value', async () => {
  const d = desk(), said: string[] = [], io = { out: (t: string) => { said.push(t); }, home: d.home!, env: d.env, secrets: d.secrets!, secretLine: async () => 'hunter2' };
  assert.equal(await qaCommand(['account', 'set', 'user.password'], d.root, io), 0);
  assert.equal(await qaCommand(['account'], d.root, io), 0);
  assert.equal(await qaCommand(['account', 'set', 'user'], d.root, io), 1);
  const page = qaPageApi({ root: d.root, home: d.home!, env: d.env, secrets: d.secrets! });
  const r = await page.actions['qa-account-set']!.run({ project: 'shop', who: 'user', login: 'a@shop.test', password: '', authenticator: SETUP }) as { said: string };
  await page.actions['qa-account-set']!.run({ project: 'shop', who: 'user', login: 'plain-name' });
  assert.equal(values(d).USER_EMAIL, 'plain-name', 'the box for signing in keeps the name the account has for it');
  const shown = JSON.stringify([said, r, page.endpoints.qa!(new URLSearchParams())]);
  assert.match(shown, /shop {2}user: password kept here/);
  assert.doesNotMatch(shown, /hunter2|GEZD|plain-name/);
  assert.equal(page.actions['qa-account-remove']!.confirm, true);
});

test('a case types the name of an authenticator and the app gets the code of that moment', async () => {
  const d = desk();
  setAccount(d, { who: 'user' }, { authenticator: SETUP });
  const secrets = values(d), sent: string[] = [], real = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => { sent.push(String(init.body)); return new Response('ok'); }) as typeof fetch;
  try {
    const api = openApi({ name: 'shop', project: qaSettings(d.root).projects.shop!, origins: ['http://localhost:3000'], secrets, codes: ['USER_AUTHENTICATOR'], load: async () => undefined, close: async () => undefined }, d.root);
    const before = codeAt(SETUP);
    await api.call('request', { method: 'POST', path: '/verify', body: '{"code":"USER_AUTHENTICATOR"}' });
    assert.ok([before, codeAt(SETUP)].some((c) => sent[0] === `{"code":"${c}"}`));
    assert.match(api.code!('request', { content: [] })[0]!, /USER_AUTHENTICATOR/, 'a saved script holds the name');
  } finally { globalThis.fetch = real; }
});
