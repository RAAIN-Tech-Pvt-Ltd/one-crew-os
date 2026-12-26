/** Connecting social accounts: tokens only in a secret store, renewed before use, and taken back (#388). */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { inboxEntries } from '../src/core/roles/service.ts';
import { accessToken, beginConnect, disconnect, finishConnect, type AccountDesk } from '../src/core/social/accounts.ts';
import { socialCommand } from '../src/core/social/cli.ts';
import { waitForReturn } from '../src/core/social/loopback.ts';
import { tick } from '../src/core/social/tick.ts';
import { VaultSecrets } from '../src/core/storage/vault.ts';
import { memorySecrets } from './fixtures/secrets.ts';
import { people, social } from './fixtures/social.ts';

const APPS = Object.fromEntries(['linkedin', 'x', 'facebook', 'instagram', 'youtube', 'tiktok'].map((p) => [p, { clientId: `${p}-app`, secretEnv: 'APP_SECRET' }]));
type Call = { url: string; method: string; headers: Record<string, string>; body: string };
type Reply = { status?: number; body: unknown } | undefined;

/** A platform that answers by address, and everything that was asked of it. */
function setup(reply: (url: URL, c: Call, n: number) => Reply, o: { apps?: object } = {}) {
  const s = social();
  mkdirSync(join(s.root, '.onecrew'), { recursive: true });
  writeFileSync(join(s.root, '.onecrew', 'social.json'), JSON.stringify({ version: 1, apps: o.apps ?? APPS }));
  const calls: Call[] = [], secrets = memorySecrets();
  const d: AccountDesk = {
    ...s.deps, secrets, env: { APP_SECRET: 'app-secret' },
    fetch: async (url, init) => { const c = { url, method: init.method ?? 'GET', headers: (init.headers ?? {}) as Record<string, string>, body: String(init.body ?? '') }; calls.push(c); const r = reply(new URL(url), c, calls.length); return new Response(JSON.stringify(r?.body ?? {}), { status: r ? (r.status ?? 200) : 404 }); },
  };
  /** Starts, then comes back with a code as the platform would. */
  const connect = async (id: string, page?: string) => { const b = beginConnect(d, id, page ? { page } : {}); return { url: new URL(b.url), account: await finishConnect(d, `${b.redirect}?code=the-code&state=${new URL(b.url).searchParams.get('state')}`) }; };
  return { ...s, d, calls, secrets, connect };
}
const x = (life = 7200, n = { v: 0 }) => (url: URL): Reply => {
  if (url.pathname.endsWith('/token')) { n.v++; return { body: { access_token: `x-access-${n.v}`, refresh_token: `x-refresh-${n.v}`, expires_in: life, scope: 'tweet.read tweet.write' } }; }
  if (url.pathname === '/2/users/me') return { body: { data: { id: '42', username: 'acme' } } };
  return { body: { revoked: true } };
};
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));

test('a connected account is on record, and its tokens are in no file under the data home', async (t) => {
  const s = setup(x());
  t.after(() => s.store.close());
  const { url, account } = await s.connect('x:acme');
  assert.deepEqual([url.origin + url.pathname, url.searchParams.get('client_id'), url.searchParams.get('code_challenge_method')], ['https://x.com/i/oauth2/authorize', 'x-app', 'S256']);
  assert.equal(url.searchParams.get('redirect_uri'), 'http://127.0.0.1:8914/callback');
  const sent = new URLSearchParams(s.calls[0]!.body);
  assert.equal(createHash('sha256').update(sent.get('code_verifier')!).digest('base64url'), url.searchParams.get('code_challenge'));
  assert.equal(s.calls[0]!.headers.authorization, `Basic ${Buffer.from('x-app:app-secret').toString('base64')}`);
  assert.equal(sent.get('client_secret'), null, 'X takes the secret in the header only');
  assert.deepEqual([account.ref, account.label, account.renews, s.store.accounts().length], ['42', '@acme', true, 1]);
  assert.ok(JSON.stringify(s.secrets.kept).includes('x-access-1'));
  const all = files(s.home).map((f) => readFileSync(f, 'latin1'));
  assert.ok(all.length > 0);
  for (const word of ['x-access-1', 'x-refresh-1', 'app-secret', sent.get('code_verifier')!]) assert.ok(all.every((text) => !text.includes(word)), word);
});

test('an expired token is renewed before it is used, once, and the new pair is kept', async (t) => {
  const s = setup(x());
  t.after(() => s.store.close());
  await s.connect('x:acme');
  assert.equal(await accessToken(s.d, 'x:acme'), 'x-access-1');
  s.set(s.now() + 2 * 3_600_000 - 60_000);
  // Two publishes at the same moment: X accepts a refresh token once, so only one of them may renew.
  assert.deepEqual(await Promise.all([accessToken(s.d, 'x:acme'), accessToken(s.d, 'x:acme')]), ['x-access-2', 'x-access-2']);
  const renewals = s.calls.filter((c) => c.body.includes('grant_type=refresh_token'));
  assert.deepEqual(renewals.map((c) => new URLSearchParams(c.body).get('refresh_token')), ['x-refresh-1']);
  assert.ok(JSON.stringify(s.secrets.kept).includes('x-refresh-2'));
});

test('a refused renewal signs the account out and says so once; a platform that is down does not', async (t) => {
  let mode = 'ok';
  const good = x();
  const s = setup((u) => (u.pathname.endsWith('/token') && mode !== 'ok' ? { status: mode === 'down' ? 503 : 400, body: { error: 'invalid_grant', error_description: 'Value passed for the token was invalid x-refresh-1' } } : good(u)));
  t.after(() => s.store.close());
  await s.connect('x:acme');
  s.set(s.now() + 3 * 3_600_000);
  mode = 'down';
  await assert.rejects(accessToken(s.d, 'x:acme'), /answered 503/);
  assert.equal(s.store.account('x:acme').ended, undefined);
  mode = 'refused';
  await assert.rejects(accessToken(s.d, 'x:acme'), (e: Error) => { assert.match(e.message, /signed out.*invalid.*accounts connect x:acme/); assert.ok(!e.message.includes('x-refresh-1')); return true; });
  await assert.rejects(accessToken(s.d, 'x:acme'), /signed out/);
  const notes = inboxEntries(s).filter((i) => i.title.includes('signed out'));
  assert.equal(notes.length, 1);
});

test('a return that was not started here, or came too late, is refused', async (t) => {
  const s = setup(x());
  t.after(() => s.store.close());
  await assert.rejects(finishConnect(s.d, 'http://127.0.0.1:8914/callback?code=c&state=s'), /nothing is being connected/);
  const b = beginConnect(s.d, 'x:acme', {});
  await assert.rejects(finishConnect(s.d, `${b.redirect}?code=c&state=guess`), /does not belong/);
  const back = `${b.redirect}?code=c&state=${new URL(b.url).searchParams.get('state')}`;
  s.set(s.now() + 21 * 60_000);
  await assert.rejects(finishConnect(s.d, back), /longer than 20 minutes/);
  assert.equal(s.calls.length, 0);
  const c = beginConnect(s.d, 'x:acme', {});
  await assert.rejects(finishConnect(s.d, `${c.redirect}?error=access_denied&state=${new URL(c.url).searchParams.get('state')}`), /refused: access_denied/);
});

test('each platform is asked in its own way, and the page to post to is chosen by the person', async (t) => {
  const s = setup((u, c) => {
    if (u.pathname.endsWith('/oauth/access_token')) return { body: { access_token: u.searchParams.get('grant_type') ? 'long-user' : 'short-user', expires_in: 5_000_000 } };
    if (u.pathname.endsWith('/me/accounts')) return { body: { data: [{ id: '1', name: 'Acme', access_token: 'page-1', instagram_business_account: { id: '900', username: 'acme.ig' } }, { id: '2', name: 'Acme Labs', access_token: 'page-2' }] } };
    if (u.pathname.endsWith('/accessToken')) return { body: { access_token: 'li-access', expires_in: 5_184_000, scope: 'w_organization_social' } };
    if (u.pathname.endsWith('/organizationAcls')) return { body: { elements: [{ organization: 'urn:li:organization:77' }, { organizationTarget: 'urn:li:organization:88' }] } };
    if (u.pathname.endsWith('/organizationsLookup')) return { body: { results: { 77: { localizedName: 'Acme' } } } };
    if (u.hostname === 'open.tiktokapis.com' && u.pathname.includes('token')) return { body: { access_token: 'tt', refresh_token: 'ttr', expires_in: 86_400, refresh_expires_in: 31_536_000, open_id: 'o1', scope: 'video.publish' } };
    if (u.pathname.includes('/user/info')) return { body: { data: { user: { open_id: 'o1', display_name: 'Acme' } }, error: { code: 'ok', message: '' } } };
    if (u.hostname === 'oauth2.googleapis.com') return { body: { access_token: 'yt', refresh_token: 'ytr', expires_in: 3599, scope: c.body && 'https://www.googleapis.com/auth/youtube.upload' } };
    if (u.pathname.endsWith('/channels')) return { body: { items: [{ id: 'UC1', snippet: { title: 'Acme TV' } }] } };
    return { body: {} };
  });
  t.after(() => s.store.close());
  await assert.rejects(s.connect('facebook:acme'), /several pages; connect again with --page and one of: 1 \(Acme\), 2 \(Acme Labs\)/);
  const fb = await s.connect('facebook:acme', '2');
  assert.deepEqual([fb.account.label, fb.account.expiresAt], ['Acme Labs', undefined]);
  assert.equal(await accessToken(s.d, 'facebook:acme'), 'page-2');
  assert.equal(fb.url.searchParams.get('scope'), 'pages_show_list,pages_read_engagement,pages_manage_posts,read_insights');
  assert.equal((await s.connect('instagram:acme')).account.ref, '900');
  const li = await s.connect('linkedin:acme', '77');
  assert.deepEqual([li.account.ref, li.account.label, li.account.renews], ['urn:li:organization:77', 'Acme', false]);
  const tt = await s.connect('tiktok:acme');
  assert.match(tt.url.searchParams.get('code_challenge')!, /^[0-9a-f]{64}$/, 'TikTok wants the hash in hex');
  assert.equal(tt.url.searchParams.get('client_key'), 'tiktok-app');
  const yt = await s.connect('youtube:acme');
  assert.deepEqual([yt.url.searchParams.get('access_type'), yt.account.label], ['offline', 'Acme TV']);
});

test('a sign-in that nothing can renew is reported a week before it ends, once, with the plans that need it', async (t) => {
  const s = setup((u) => (u.pathname.endsWith('/accessToken') ? { body: { access_token: 'li', expires_in: 60 * 86_400 } } : u.pathname.endsWith('/organizationAcls') ? { body: { elements: [{ organization: 'urn:li:organization:77' }] } } : { body: {} }));
  t.after(() => s.store.close());
  await s.connect('linkedin:acme');
  const notes = () => inboxEntries(s).filter((i) => i.title.includes('ends soon'));
  await tick(s.deps);
  assert.equal(notes().length, 0);
  s.set(s.now() + 54 * 86_400_000);
  await tick(s.deps);
  await tick(s.deps);
  assert.equal(notes().length, 1);
  s.set(s.now() + 10 * 86_400_000);
  await assert.rejects(accessToken(s.d, 'linkedin:acme'), /no way to renew/);
});

test('disconnecting takes the sign-in back and forgets the tokens, also when the platform refuses', async (t) => {
  let down = false;
  const good = x();
  const s = setup((u) => (down && u.pathname.endsWith('/revoke') ? { status: 500, body: {} } : good(u)));
  t.after(() => s.store.close());
  await s.connect('x:acme');
  assert.deepEqual(await disconnect(s.d, 'x:acme'), { revoked: true });
  assert.equal(new URLSearchParams(s.calls.at(-1)!.body).get('token'), 'x-refresh-1');
  assert.deepEqual([s.secrets.kept, s.store.accounts()], [{}, []]);
  await s.connect('x:acme');
  down = true;
  assert.match((await disconnect(s.d, 'x:acme')).why!, /answered 500/);
  assert.deepEqual([s.secrets.kept, s.store.accounts()], [{}, []]);
});

test('in a company, only people who approve posts connect an account', async (t) => {
  const s = setup(x());
  t.after(() => s.store.close());
  people(s.root);
  assert.throws(() => beginConnect(s.d, 'x:acme', { who: { id: 'sam' } }), /sam is employee/);
  assert.throws(() => beginConnect(s.d, 'x:acme', {}), /say who you are/);
  assert.ok(beginConnect(s.d, 'x:acme', { who: { id: 'maya' } }).url);
});

test('the settings name an app\'s secret and never hold it, and a missing app says what to register', async (t) => {
  const s = setup(x(), { apps: { linkedin: { clientId: 'abc', clientSecret: 'oops' } } });
  t.after(() => s.store.close());
  assert.throws(() => beginConnect(s.d, 'linkedin:acme', {}), /never written here[\s\S]*secretEnv is missing/);
  writeFileSync(join(s.root, '.onecrew', 'social.json'), JSON.stringify({ version: 1 }));
  assert.throws(() => beginConnect(s.d, 'linkedin:acme', {}), /Register one at linkedin\.com\/developers.*http:\/\/localhost:8914\/callback/);
});

test('the terminal connects through the browser and a listener on this computer, and lists the account', async (t) => {
  const s = setup(x(), { apps: { x: { clientId: 'x-app', redirect: 'http://127.0.0.1:18914/callback' } } });
  t.after(() => s.store.close());
  const lines: string[] = [];
  const pages: Promise<[number, string]>[] = [];
  const io = { ...s.d, out: (l: string) => { lines.push(l); }, home: s.home, open: (url: string) => {
    const back = `http://127.0.0.1:18914/callback?code=c&state=${new URL(url).searchParams.get('state')}`;
    pages.push(fetch('http://127.0.0.1:18914/favicon.ico').then(async (r) => [r.status, await r.text()]), fetch(back).then(async (r) => [r.status, await r.text()]));
  } };
  assert.equal(await socialCommand(['accounts', 'connect', 'x:acme'], s.root, io), 0, lines.join('\n'));
  const [stray, done] = await Promise.all(pages);
  assert.equal(stray![0], 404);
  assert.match(done![1], /x:acme is connected to @acme\. You can close this page/);
  assert.equal(await socialCommand(['accounts'], s.root, io), 0);
  assert.match(lines.at(-1)!, /^x:acme +@acme {2}signed in/);
  assert.equal(await socialCommand(['accounts', 'connect', 'x:acme', '--paste'], s.root, io), 0);
  const state = /state=([\w-]+)/.exec(lines.at(-2)!)![1];
  assert.equal(await socialCommand(['accounts', 'finish', `http://127.0.0.1:18914/callback?code=c&state=${state}`], s.root, io), 0);
  assert.equal(await socialCommand(['accounts', 'check', 'x:acme'], s.root, io), 0);
  assert.equal(await socialCommand(['secret', 'set', 'SLACK_BOT_TOKEN'], s.root, { ...io, secretLine: async () => 'xoxb-1' }), 0);
  assert.equal(s.secrets.kept.SLACK_BOT_TOKEN, 'xoxb-1');
  assert.ok(!lines.join('\n').includes('xoxb-1'));
});

test('nobody coming back ends the wait', async () => {
  await assert.rejects(waitForReturn('http://127.0.0.1:18915/callback', async () => 1, { said: () => '', ms: 30 }), /nobody finished/);
});

test('a server without a secret store keeps secrets in a file that says nothing without its key', () => {
  const s = social();
  const key = Buffer.alloc(32, 7).toString('base64');
  const v = new VaultSecrets(s.home, key);
  v.set('social.a.x.acme', 'token-one'); v.set('other', 'token-two');
  assert.deepEqual([v.get('social.a.x.acme'), v.get('other'), v.get('none')], ['token-one', 'token-two', undefined]);
  const file = join(s.home, 'secrets.json');
  assert.ok(!readFileSync(file, 'utf8').includes('token-'));
  assert.throws(() => new VaultSecrets(s.home, Buffer.alloc(32, 8).toString('base64')).get('other'), /not the key/);
  const kept = JSON.parse(readFileSync(file, 'utf8')) as { items: Record<string, unknown> };
  writeFileSync(file, JSON.stringify({ ...kept, items: { other: kept.items['social.a.x.acme'] } }));
  assert.throws(() => v.get('other'), /the file was changed/, 'one secret cannot stand in for another');
  v.delete('other');
  assert.equal(v.get('other'), undefined);
  assert.throws(() => new VaultSecrets(s.home, 'short'), /32 random bytes/);
  s.store.close();
});

test('an app is kept from the terminal: its id in the settings, its secret only in the secret store', async (t) => {
  const s = social();
  t.after(() => s.store.close());
  const secrets = memorySecrets(), said: string[] = [];
  const io = { out: (x: string) => { said.push(x); }, home: s.home, now: s.now, env: {}, secrets, secretLine: async () => 'tt-secret' } as never;
  assert.equal(await socialCommand(['app'], s.root, io), 0);
  assert.match(said.join('\n'), /tiktok +not set +register at developers\.tiktok\.com.*return address http:\/\/127\.0\.0\.1:8914\/callback/);
  assert.equal(await socialCommand(['app', 'set', 'tiktok', 'tt-app'], s.root, io), 0, said.join('\n'));
  const kept = readFileSync(join(s.root, '.onecrew', 'social.json'), 'utf8');
  assert.match(kept, /tt-app/);
  assert.ok(!kept.includes('tt-secret'));
  assert.equal(secrets.get('TIKTOK_SECRET'), 'tt-secret');
});
