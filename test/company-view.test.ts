// The company server's pages used from a person's own computer: the same sign-in, the same rules, and nothing kept here.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { addEmployee, resolve } from '../src/core/company/people.ts';
import { hostCommand } from '../src/core/host/cli.ts';
import { CompanyView, describe, type Fetch } from '../src/core/host/company-view.ts';
import { firstRun } from '../src/core/host/first-run.ts';
import { auditFile, readAudit } from '../src/core/hub/audit.ts';
import { hubAddressFile } from '../src/core/hub/client.ts';
import { createSession, sessionsFile } from '../src/core/hub/sessions.ts';
import type { Http } from '../src/core/hub/signin.ts';
import { createHosted } from '../src/web/hosted.ts';
import { WebHost } from '../src/web/server.ts';

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), `crew-view-${p}-`));
const ORIGIN = 'https://crew.acme.test';
const github: Http = async (url) => (url.endsWith('/users/boss') ? { status: 200, json: async () => ({ id: 1, login: 'boss', type: 'User' }) } : { status: 404, json: async () => ({}) });

/** A company server, and a computer whose sign-in there belongs to `who`. */
async function world(t: TestContext, who = 'boss') {
  const root = join(tmp('co'), 'company'), server = tmp('server'), home = tmp('home');
  mkdirSync(root, { recursive: true });
  await firstRun(root, server, { company: 'Acme', login: 'boss', email: 'boss@acme.test', clientId: 'Iv1.abc123def456' }, github);
  addEmployee(root, { id: 'dev', githubId: 3, login: 'dev', email: 'dev@acme.test', department: 'eng', position: 'x', authority: 'employee' });
  const site = createHosted({ root, home: server, folder: join(server, 'reports'), origin: ORIGIN, people: join(server, 'people'), http: github, holdMs: 0, chat: { answerer: () => undefined } });
  const s = createServer((q, r) => void site.handle(q, r));
  await new Promise<void>((ok) => { s.listen(0, '127.0.0.1', ok); });
  const port = (s.address() as AddressInfo).port;
  t.after(async () => { await site.stop(); s.closeAllConnections(); s.close(); });
  const raw = (path: string, init: { method: string; headers: Record<string, string>; body?: string }): Promise<{ status: number; text: () => Promise<string> }> => new Promise((ok, no) => {
    const q = request({ port, host: '127.0.0.1', method: init.method, path, headers: { ...init.headers, host: 'crew.acme.test' } }, (r) => { let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => ok({ status: r.statusCode!, text: async () => b })); });
    q.on('error', no);
    q.end(init.body);
  });
  const http: Fetch = (url, init) => raw(url.slice(ORIGIN.length), init);
  const sid = createSession(sessionsFile(server), resolve(root, who)!, Date.now());
  const file = join(home, 'hub', 'remote', 'crew.acme.test.session');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, sid);
  mkdirSync(dirname(hubAddressFile(home)), { recursive: true });
  writeFileSync(hubAddressFile(home), ORIGIN);
  return { root, server, home, file, http, raw, sid, view: new CompanyView(home, http) };
}

test('a computer reads and changes what its person may on the company server, and no more', async (t) => {
  const w = await world(t);
  const people = await w.view.take<{ people: { id: string }[] }>('GET', 'read/people');
  assert.deepEqual(people.people.map((p) => p.id).sort(), ['boss', 'dev']);
  const s = await w.view.take<{ csrf: string; reads: string[]; actions: { name: string }[] }>('GET', 'read/session');
  assert.equal(s.csrf, '', 'a browser token is not handed to a computer');
  assert.ok(s.reads.includes('decisions'));
  assert.ok(!s.actions.some((a) => a.name === 'connect-start'), 'that one comes back to a browser on the server');
  await w.view.take('POST', 'do/company-setting', { key: 'hiring', value: '2', confirm: true });
  assert.ok(readAudit(auditFile(w.server)).some((e) => e.who === 'boss' && e.what === 'web company-setting' && e.outcome === 'ok'), 'written down there as theirs');
  await assert.rejects(w.view.take('POST', 'do/connect-start', { kind: 'google', confirm: true }), /cannot do that/);

  const auth = { authorization: `Bearer ${w.sid}`, 'content-type': 'application/json', 'idempotency-key': 'k-12345678' };
  assert.equal((await w.raw('/api/app/do/company-setting', { method: 'POST', headers: { ...auth, origin: 'https://evil.test' }, body: '{}' })).status, 403, 'a page of any site is refused');
  assert.notEqual((await w.raw('/api/app/read/people', { method: 'GET', headers: { cookie: `__Host-onecrew-hub=${w.sid}` } })).status, 200, 'nor a cookie in place of the header');
  assert.equal((await w.raw('/api/app/read/people', { method: 'GET', headers: { authorization: 'Bearer aaaaaaaaaaaaaaaaaaaaaaaaaaaa' } })).status, 401);
});

test('an employee on their own computer is refused what they are refused on the server', async (t) => {
  const w = await world(t, 'dev');
  const s = await w.view.take<{ actions: { name: string }[] }>('GET', 'read/session');
  assert.ok(!s.actions.some((a) => a.name === 'company-setting'));
  await assert.rejects(w.view.take('POST', 'do/company-setting', { key: 'hiring', value: '2', confirm: true }), /cannot do that/);
});

test('the browser on this computer switches to the company and back, and its own token guards every change', async (t) => {
  const w = await world(t), appDir = tmp('app');
  writeFileSync(join(appDir, 'index.html'), '<html lang="en"><body>app</body></html>');
  const web = new WebHost({ app: true, appDirs: [appDir], company: w.view, endpoints: { people: () => ({ people: [{ id: 'here' }] }) }, actions: {} });
  const started = await web.start(), base = `http://127.0.0.1:${started.port}`;
  t.after(async () => { await web.stop(); });
  const login = await fetch(`${base}/login?token=${started.url!.split('token=')[1]}`, { redirect: 'manual' });
  const cookie = login.headers.getSetCookie()[0]!.split(';')[0]!;
  const get = async (p: string): Promise<any> => (await fetch(base + p, { headers: { cookie } })).json();
  const here = await get('/api/session');
  assert.deepEqual(here.view, { address: ORIGIN, on: false });
  const act = (name: string, b: unknown, token: string = here.csrf): Promise<Response> => fetch(`${base}/api/action/${name}`, { method: 'POST', headers: { cookie, origin: base, 'content-type': 'application/json', 'x-onecrew-csrf': token, 'idempotency-key': `${name}-${Math.random()}` }, body: JSON.stringify(b) });
  assert.deepEqual((await get('/api/people')).people, [{ id: 'here' }]);
  assert.equal((await act('company-view', { on: true }, 'x'.repeat(here.csrf.length))).status, 403);
  assert.equal((await act('company-view', { on: true })).status, 200);

  assert.match(await (await fetch(`${base}/app/people`, { headers: { cookie } })).text(), /data-host="1" data-via="https:\/\/crew\.acme\.test" data-terminal="0"/);
  const there = await get('/api/session');
  assert.equal(there.csrf, here.csrf, 'this browser keeps its own token');
  assert.equal(there.host.company, 'Acme');
  assert.equal((await get('/api/people')).people.length, 2);
  assert.equal((await act('company-setting', { key: 'hiring', value: '2', confirm: true })).status, 200);
  assert.equal((await act('company-setting', { key: 'hiring', value: '1', confirm: true }, 'x'.repeat(here.csrf.length))).status, 403);
  const refused = await act('company-setting', { key: 'hiring', value: '2' });
  assert.equal(refused.status, 409);
  assert.match(((await refused.json()) as { error: string }).error, /confirm: true/);
  assert.equal((await get('/api/company-waiting')).waiting, 0);

  // The sign-in there ends: the page is told why, and this computer's own pages are one press away.
  writeFileSync(w.file, 'b'.repeat(40));
  assert.match((await get('/api/session')).view.problem, /sign-in on crew\.acme\.test ended/);
  assert.equal((await act('company-view', { on: false })).status, 200);
  assert.deepEqual((await get('/api/people')).people, [{ id: 'here' }]);
});

test('the terminal shows and does the same with host show and host do', async (t) => {
  const w = await world(t), out: string[] = [];
  const run = async (args: string[], ask: ((q: string) => Promise<string>) | null = null): Promise<[number, string]> => {
    out.length = 0;
    const code = await hostCommand(args, tmp('r'), (x) => out.push(x), { home: w.home, server: w.http, ask });
    return [code, out.join('\n')];
  };
  assert.match((await run(['show']))[1], /Pages of Acme: .*people/);
  assert.match((await run(['show', 'people']))[1], /people \(2\)\n {2}boss/);
  assert.equal(JSON.parse((await run(['show', 'people', '--json']))[1]).people.length, 2);
  assert.match((await run(['show', 'nothing']))[1], /no page 'nothing'/);
  assert.equal((await run(['do', 'company-setting', 'key=hiring', 'value=2']))[0], 2, 'a change is not made without a yes');
  assert.match((await run(['do', 'company-setting', 'key=hiring', 'value=2'], async () => 'n'))[1], /Nothing was changed/);
  assert.equal((await run(['do', 'company-setting', 'key=hiring', 'value=2', '--yes']))[0], 0);
  assert.equal((await run(['do', 'company-setting', 'hiring']))[0], 1);
  assert.deepEqual(describe({ people: [{ id: 'a', x: { y: 1 }, state: 'active' }], total: 1 }), ['people (1)', '  a  active', 'total: 1']);
});

test('a server that is away, old or signed out is said in words', async (t) => {
  const w = await world(t);
  const as = (http: Fetch) => new CompanyView(w.home, http).ask('GET', 'read/session');
  assert.match((await as(async () => { throw new Error('connect ECONNREFUSED'); })).text, /crew\.acme\.test did not answer: connect ECONNREFUSED/);
  assert.match((await as(async () => ({ status: 404, text: async () => '{}' }))).text, /older version/);
  assert.match((await as(async () => ({ status: 401, text: async () => '{}' }))).text, /ended/);
  assert.match((await new CompanyView(tmp('none')).ask('GET', 'read/session')).text, /not signed in to a company server/);
});
