import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee, resolve } from '../src/core/company/people.ts';
import { chatServices } from '../src/core/delivery/services.ts';
import { GoogleDrive, SCOPE, type OAuthKey } from '../src/core/drive/google.ts';
import { readConfig } from '../src/core/drive/layout.ts';
import { StandInDrive } from '../src/core/drive/standin.ts';
import { driveState } from '../src/core/host/drive-key.ts';
import { firstRun } from '../src/core/host/first-run.ts';
import { appJwt, GitHubKeeper, installationToken, manifest, readApp } from '../src/core/host/github-app.ts';
import { endSlack, keepApp, slackAppAt, SLACK_SECRET, slackState, takeGoogle, takeSlack, useServerSecrets } from '../src/core/host/org-services.ts';
import { createSession, sessionsFile } from '../src/core/hub/sessions.ts';
import type { Http } from '../src/core/hub/signin.ts';
import { SECRETS_KEY, secretStore } from '../src/core/storage/vault.ts';
import { ConnectDesk } from '../src/web/connect.ts';
import { createHosted } from '../src/web/hosted.ts';

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), `crew-connect-${p}-`));
const ORIGIN = 'https://crew.acme.test', GOOGLE = '123-abc.apps.googleusercontent.com', SECRET = 'a-client-secret-of-the-company';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } });

/** GitHub, Google and Slack as these flows see them; `asked` is everything that was sent. */
function outside(o: { user?: number; installed?: boolean; googleScope?: string; expires?: number } = {}) {
  const asked: { url: string; auth: string; body: string }[] = [];
  let n = 0;
  const http: Http = async (url, init) => {
    asked.push({ url, auth: (init.headers as Record<string, string>).authorization ?? '', body: String(init.body ?? '') });
    const ok = (status: number, b: unknown) => ({ status, json: async () => b });
    if (/users\/boss$/.test(url)) return ok(200, { id: 1, login: 'boss', type: 'User' });
    if (/users\/acme$/.test(url)) return ok(200, { id: 9, login: 'acme', type: 'Organization' });
    if (/app-manifests\/good-code-1\/conversions$/.test(url)) return ok(201, { id: 77, slug: 'onecrew-os-acme', client_id: 'Iv1.app', client_secret: 'app-secret', pem: privateKey, owner: { login: 'acme' } });
    if (/\/app\/installations\?/.test(url)) return ok(200, [{ id: 5, account: { login: 'someone-else' } }, ...(o.installed === false ? [] : [{ id: 6, account: { login: 'Acme' } }])]);
    if (/installations\/6\/access_tokens$/.test(url)) return ok(201, { token: `ghs_${++n}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    if (/login\/oauth\/access_token$/.test(url)) return ok(200, { access_token: `ghu_${++n}`, expires_in: o.expires ?? 28_800, refresh_token: `ghr_${n}` });
    if (/api\.github\.com\/user$/.test(url)) return ok(200, { id: o.user ?? 3, login: 'dev' });
    if (/oauth2\.googleapis\.com\/token$/.test(url)) return ok(200, { access_token: 'x', refresh_token: 'g-refresh', scope: o.googleScope ?? SCOPE });
    if (/oauth\.v2\.access$/.test(url)) return ok(200, { ok: true, access_token: 'xoxb-1', team: { name: 'Acme chat' } });
    return ok(/auth\.revoke$/.test(url) ? 200 : 404, {});
  };
  return { http, asked };
}
async function company(http: Http): Promise<{ root: string; home: string }> {
  const root = join(tmp('co'), 'company'), home = tmp('home');
  mkdirSync(root, { recursive: true });
  await firstRun(root, home, { company: 'Acme', login: 'boss', email: 'boss@acme.test', clientId: 'Iv1.abc123def456' }, http);
  addEmployee(root, { id: 'dev', githubId: 3, login: 'dev', email: 'dev@acme.test', department: 'eng', position: 'Engineer', authority: 'employee' } as Parameters<typeof addEmployee>[1]);
  return { root, home };
}
function deskOf(root: string, home: string, http: Http, given: string[] = [], clock = { t: Date.now() }) {
  const keeper = new GitHubKeeper({ home, http, now: () => clock.t, give: (t) => { given.push(t); }, givePerson: (id, t) => { given.push(`${id}:${t}`); } });
  return { keeper, clock, desk: new ConnectDesk({ root, home, origin: ORIGIN, keeper, http, now: () => clock.t, company: () => 'Acme', mayConnect: () => undefined, changed: () => undefined }) };
}
const stateOf = (url: string): string => new URL(url).searchParams.get('state')!;
const q = (o: Record<string, string>): URLSearchParams => new URLSearchParams(o);

test('GitHub is connected by making and installing the company\'s app, and the server then works with its hourly access', async () => {
  const { http, asked } = outside(), { root, home } = await company(http), given: string[] = [], { desk, keeper, clock } = deskOf(root, home, http, given);
  const boss = resolve(root, 'boss')!;
  assert.throws(() => desk.start('github', boss, 's1', { org: 'a/b' }), /name of your GitHub organization/);
  const go = desk.start('github', boss, 's1', { org: 'acme' }), m = JSON.parse(go.post!.manifest!);
  assert.match(go.url, /^https:\/\/github\.com\/organizations\/acme\/settings\/apps\/new\?state=/);
  assert.equal(m.public, false);
  assert.equal(m.hook_attributes.active, false);
  assert.deepEqual([m.redirect_url, m.callback_urls[0], m.setup_url], [`${ORIGIN}/connect/github`, `${ORIGIN}/connect/person`, `${ORIGIN}/connect/installed`]);
  assert.ok(String(manifest(ORIGIN, 'A company with a very long name indeed').name).length <= 34);

  const state = stateOf(go.url);
  assert.equal((await desk.back('github', q({ code: 'good-code-1', state }), boss, 'another-session', true)).to, '/app/connections?tab=company');
  assert.equal(readApp(home), undefined, 'a sign-in is finished only in the browser that began it');
  const again = stateOf(desk.start('github', boss, 's1', { org: 'acme' }).url);
  assert.equal((await desk.back('github', q({ code: 'good-code-1', state: again }), boss, 's1', true)).to, 'https://github.com/apps/onecrew-os-acme/installations/new');
  await desk.back('github', q({ code: 'good-code-1', state: again }), boss, 's1', true);
  assert.match(desk.note('boss')!.text, /no longer open/, 'a way back is good once');
  assert.doesNotMatch(JSON.stringify(desk.view()), /app-secret|PRIVATE KEY/);

  // The address may name any installation; only what GitHub answers to the app itself is used.
  await desk.back('installed', q({ installation_id: '5' }), boss, 's1', true);
  assert.equal(readApp(home)!.installation, 6);
  assert.deepEqual(given, ['ghs_1']);
  assert.match(desk.note('boss')!.text, /GitHub is connected: acme/);
  const [h, b, s] = asked.find((a) => a.url.includes('/app/installations?'))!.auth.slice(7).split('.') as [string, string, string];
  assert.ok(createVerify('RSA-SHA256').update(`${h}.${b}`).verify(publicKey, Buffer.from(s, 'base64url')));

  assert.equal(await keeper.renew(), false, 'it still lasts');
  clock.t += 41 * 60_000;
  assert.equal(await keeper.renew(), true);
  assert.deepEqual(given, ['ghs_1', 'ghs_2']);
});

test('an app that is not installed is said, and access that ended is shown and not hidden', async () => {
  const { http } = outside({ installed: false }), { root, home } = await company(http), { desk } = deskOf(root, home, http), boss = resolve(root, 'boss')!;
  await desk.back('github', q({ code: 'good-code-1', state: stateOf(desk.start('github', boss, 's', { org: 'acme' }).url) }), boss, 's', true);
  await desk.back('installed', q({}), boss, 's', true);
  assert.match(desk.note('boss')!.text, /not installed in acme yet/);
  await desk.back('installed', q({}), resolve(root, 'dev')!, 's', false);
  assert.match(desk.note('dev')!.text, /only a company owner/);
  await assert.rejects(installationToken({ ...readApp(home)!, installation: 404 }, http), /no longer installed/);
  assert.equal(appJwt(readApp(home)!).split('.').length, 3);
});

test('a person connects their own GitHub only as themself, and it is renewed before it ends', async () => {
  const made = async (user: number) => {
    const { http } = outside({ user }), { root, home } = await company(http), given: string[] = [], d = deskOf(root, home, http, given), boss = resolve(root, 'boss')!, dev = resolve(root, 'dev')!;
    await d.desk.back('github', q({ code: 'good-code-1', state: stateOf(d.desk.start('github', boss, 'b', { org: 'acme' }).url) }), boss, 'b', true);
    const go = d.desk.start('my-github', dev, 'd', {});
    assert.equal(new URL(go.url).searchParams.get('code_challenge_method'), 'S256');
    await d.desk.back('person', q({ code: 'c', state: stateOf(go.url) }), dev, 'd', false);
    return { ...d, given, home };
  };
  const other = await made(99);
  assert.deepEqual(other.given, []);
  assert.match(other.desk.note('dev')!.text, /signed in to GitHub as dev, and here you are dev/);
  const ok = await made(3);
  assert.deepEqual(ok.given, ['dev:ghu_1']);
  await ok.keeper.renewPeople();
  assert.equal(ok.given.length, 1);
  ok.clock.t += 7 * 3_600_000;
  await ok.keeper.renewPeople();
  assert.deepEqual(ok.given, ['dev:ghu_1', 'dev:ghu_2']);
});

test('signing in with Google makes the company folders, and the lasting access stays out of the repository', async () => {
  const before = process.env.ONECREW_DRIVE_KEY;
  try {
    const { http, asked } = outside(), { root, home } = await company(http), drive = new StandInDrive(join(tmp('d'), 'drive.json'), []);
    const top = drive.root().id, made: OAuthKey[] = [];
    const api = Object.assign(Object.create(drive) as StandInDrive, { email: async () => 'boss@acme.test', create: (p: string, name: string, type: string) => drive.create(p === 'root' ? top : p, name, type) });
    assert.throws(() => keepApp(home, 'google', 'wrong', SECRET), /not a Google client ID/);
    assert.throws(() => keepApp(home, 'google', GOOGLE, ''), /client secret is missing/);
    keepApp(home, 'google', GOOGLE, SECRET);
    assert.equal(keepApp(home, 'google', '', '').clientSecret, SECRET, 'connecting again asks for nothing');
    assert.match(await takeGoogle(root, home, ORIGIN, 'code', '', http, (k) => { made.push(k); return api; }), /connected as boss@acme\.test/);
    assert.match(asked.at(-1)!.body, /redirect_uri=https%3A%2F%2Fcrew\.acme\.test%2Fconnect%2Fgoogle/);
    const d = driveState(root, home);
    assert.equal(d.account, 'boss@acme.test');
    assert.equal(d.folders, d.of);
    assert.doesNotMatch(JSON.stringify(readConfig(root)), /g-refresh/);
    assert.equal(GoogleDrive.fromEnv()!.account, 'boss@acme.test');
    await assert.rejects(takeGoogle(root, home, ORIGIN, 'code', '', outside({ googleScope: 'openid' }).http, () => api), /was not ticked/);
    const ended = new GoogleDrive(made[0]!, async () => ({ ok: false, status: 400, text: async () => '{"error":"invalid_grant"}' }) as Response);
    await assert.rejects(ended.children('x'), /connects Google Drive again/);
  } finally { if (before === undefined) delete process.env.ONECREW_DRIVE_KEY; else process.env.ONECREW_DRIVE_KEY = before; }
});

test('Slack is connected with its token sealed on the server, and disconnecting takes it away', async () => {
  const before = process.env[SECRETS_KEY];
  delete process.env[SECRETS_KEY];
  try {
    const { http, asked } = outside(), { root, home } = await company(http);
    useServerSecrets(home);
    const m = JSON.parse(new URL(slackAppAt(ORIGIN, 'Acme')).searchParams.get('manifest_json')!);
    assert.deepEqual(m.oauth_config.redirect_urls, [`${ORIGIN}/connect/slack`]);
    keepApp(home, 'slack', '123.456', SECRET);
    assert.match(await takeSlack(root, home, ORIGIN, 'code', 'boss', http), /connected to Acme chat/);
    assert.deepEqual(slackState(root), { team: 'Acme chat', by: 'boss' });
    assert.equal(chatServices(root).slack!.secretEnv, SLACK_SECRET);
    assert.equal(secretStore(home).get(SLACK_SECRET), 'xoxb-1');
    assert.doesNotMatch(readFileSync(join(home, 'secrets.json'), 'utf8') + readFileSync(join(root, '.onecrew', 'connectors.json'), 'utf8'), /xoxb/);
    await endSlack(root, home, 'boss', http);
    assert.match(asked.at(-1)!.url, /auth\.revoke$/);
    assert.equal(slackState(root), undefined);
    assert.equal(secretStore(home).get(SLACK_SECRET), undefined);
    assert.equal(chatServices(root).slack, undefined);
  } finally { if (before === undefined) delete process.env[SECRETS_KEY]; else process.env[SECRETS_KEY] = before; }
});

test('over the web: owners connect, the way back needs the session, and GitHub may be sent the form', async () => {
  const { http } = outside(), { root, home } = await company(http), app = tmp('app'), given: string[] = [];
  writeFileSync(join(app, 'index.html'), '<html lang="en"><body>app</body></html>');
  const site = createHosted({ root, home, folder: join(home, 'reports'), origin: ORIGIN, people: join(home, 'people'), appDirs: [app], http, holdMs: 0, chat: { answerer: () => undefined }, giveToken: (t) => { given.push(t); } } as Parameters<typeof createHosted>[0]);
  const s = createServer((a, b) => void site.handle(a, b));
  await new Promise<void>((ok) => { s.listen(0, '127.0.0.1', ok); });
  const call = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown): Promise<{ status: number; body: string; headers: Record<string, unknown> }> => new Promise((ok, no) => {
    const r = request({ port: (s.address() as AddressInfo).port, host: '127.0.0.1', method, path, headers: { host: 'crew.acme.test', ...headers } }, (x) => { let t = ''; x.on('data', (c) => { t += c; }); x.on('end', () => ok({ status: x.statusCode!, body: t, headers: x.headers })); });
    r.on('error', no);
    r.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const as = async (id: string) => {
    const cookie = `__Host-onecrew-hub=${createSession(sessionsFile(home), resolve(root, id)!, Date.now())}`, csrf = JSON.parse((await call('GET', '/api/session', { cookie })).body).csrf as string;
    let n = 0;
    return { cookie, act: (name: string, b: unknown) => call('POST', `/api/action/${name}`, { cookie, origin: ORIGIN, 'x-onecrew-csrf': csrf, 'content-type': 'application/json', 'idempotency-key': `${name}-${id}-${++n}-key` }, b) };
  };
  try {
    const boss = await as('boss'), dev = await as('dev');
    for (const n of ['connect-start', 'connect-check', 'connect-remove']) assert.equal((await dev.act(n, { kind: 'github', org: 'acme', confirm: true })).status, 404, n);
    assert.match((await dev.act('connect-mine', {})).body, /needs Linux|not started as root|not switched on|not allowed|owner/i);
    assert.match((await boss.act('connect-start', { kind: 'my-github', confirm: true })).body, /nothing is connected as/);
    const go = JSON.parse((await boss.act('connect-start', { kind: 'github', org: 'acme', confirm: true })).body).result as { url: string };
    const back = `/connect/github?code=good-code-1&state=${stateOf(go.url)}`;
    // A request another site started carries no cookie: the page asks once more by itself.
    const bounce = await call('GET', `${back}&x=%22%3E%3Cscript%3E`);
    assert.equal(bounce.status, 200);
    assert.match(bounce.body, /http-equiv="refresh" content="0;url=\/connect\/github\?/);
    assert.doesNotMatch(bounce.body, /<script>/);
    assert.match(String(bounce.headers['content-security-policy']), /form-action 'self' https:\/\/github\.com;/);
    assert.equal((await call('GET', `${back}&here=1`)).headers.location, '/');
    assert.equal(existsSync(join(home, 'host', 'github-app.json')), false);
    assert.match(String((await call('GET', `${back}&here=1`, { cookie: boss.cookie })).headers.location), /apps\/onecrew-os-acme\/installations\/new$/);
    assert.equal((await call('GET', '/connect/installed?here=1', { cookie: boss.cookie })).headers.location, '/app/connections?tab=company');
    assert.deepEqual(given, ['ghs_1']);
    const seen = JSON.parse((await call('GET', '/api/server', { cookie: boss.cookie })).body);
    assert.deepEqual(seen.connect.github, { owner: 'acme', app: 'onecrew-os-acme', installed: true });
    assert.equal(seen.signIns.github, true);
    assert.match(seen.note.text, /GitHub is connected/);
    // Posts: the page is there for who may approve them, and a return nobody started connects nothing.
    const session = async (cookie: string) => JSON.parse((await call('GET', '/api/session', { cookie })).body) as { host: { pages: string[] } };
    assert.ok((await session(boss.cookie)).host.pages.includes('/posts'));
    assert.ok(!(await session(dev.cookie)).host.pages.includes('/posts'));
    assert.equal((await call('GET', '/api/social-accounts', { cookie: dev.cookie })).status, 404);
    assert.equal((await call('GET', '/api/media/../../secret.txt', { cookie: boss.cookie })).status, 404);
    assert.match(String((await call('GET', '/connect/social?code=c&state=x&here=1', { cookie: boss.cookie })).headers.location), /^\/app\/connections\?tab=company&part=social&problem=nothing%20is%20being%20connected/);
    assert.match(String((await call('GET', '/connect/social?code=c&state=x&here=1', { cookie: dev.cookie })).headers.location), /problem=you%20may%20not/);
    assert.equal(JSON.parse((await call('GET', '/api/server', { cookie: dev.cookie })).body).connect, undefined);
  } finally { await site.stop(); s.closeAllConnections(); s.close(); }
});
