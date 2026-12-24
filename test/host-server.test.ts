import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { list, propose } from '../src/core/company/decisions.ts';
import { addEmployee, resolve, setStatus } from '../src/core/company/people.ts';
import { signInRequired } from '../src/core/company/signin-rule.ts';
import { hostCommand } from '../src/core/host/cli.ts';
import { codeFile, firstRun, hostState, setupCode } from '../src/core/host/first-run.ts';
import { Members, whyNotSeparate } from '../src/core/host/members.ts';
import { answerOnce, ServerConnection } from '../src/core/host/relay.ts';
import { auditFile, readAudit, verifyAudit } from '../src/core/hub/audit.ts';
import { createSession, sessionsFile } from '../src/core/hub/sessions.ts';
import type { Http } from '../src/core/hub/signin.ts';
import { createHosted } from '../src/web/hosted.ts';

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), `crew-host-${p}-`));
const CLIENT = 'Iv1.abc123def456', ORIGIN = 'https://crew.acme.test';
const github: Http = async (url) => {
  const login = /users\/([\w-]+)$/.exec(url)?.[1];
  if (login === 'boss') return { status: 200, json: async () => ({ id: 1, login: 'boss', type: 'User' }) };
  if (login === 'acme') return { status: 200, json: async () => ({ id: 9, login: 'acme', type: 'Organization' }) };
  return { status: 404, json: async () => ({}) };
};
interface Reply { status: number; body: string; headers: Record<string, string | string[] | undefined>; json: () => any }

async function server(o: { setUp?: boolean } = {}) {
  const root = join(tmp('co'), 'company'), home = tmp('home'), app = tmp('app');
  writeFileSync(join(app, 'index.html'), '<html lang="en"><body>app</body></html>');
  mkdirSync(root, { recursive: true });
  if (o.setUp !== false) {
    await firstRun(root, home, { company: 'Acme', login: 'boss', email: 'boss@acme.test', clientId: CLIENT }, github);
    for (const [id, gid, authority] of [['dev', 3, 'employee'], ['aud', 5, 'auditor'], ['sys', 6, 'system_administrator']] as const) addEmployee(root, { id, githubId: gid, login: id, email: `${id}@acme.test`, department: 'eng', position: 'Engineer', authority });
  }
  const clock = { t: Date.now() };
  const site = createHosted({ root, home, folder: join(home, 'reports'), origin: ORIGIN, people: join(home, 'people'), appDirs: [app], http: github, now: () => clock.t, holdMs: 0, chat: { answerer: () => undefined } });
  const s: Server = createServer((q, r) => void site.handle(q, r));
  await new Promise<void>((ok) => { s.listen(0, '127.0.0.1', ok); });
  const port = (s.address() as AddressInfo).port;
  const call = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown): Promise<Reply> => new Promise((ok, no) => {
    const q = request({ port, host: '127.0.0.1', method, path, headers: { host: new URL(ORIGIN).host, ...headers } }, (r) => { let t = ''; r.on('data', (c) => { t += c; }); r.on('end', () => ok({ status: r.statusCode!, body: t, headers: r.headers, json: () => JSON.parse(t) })); });
    q.on('error', no);
    q.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const as = async (id: string) => {
    const sid = createSession(sessionsFile(home), resolve(root, id)!, clock.t), cookie = `__Host-onecrew-hub=${sid}`;
    const csrf = (await call('GET', '/api/session', { cookie })).json().csrf as string;
    let n = 0;
    return {
      sid, cookie, get: (p: string) => call('GET', p, { cookie }),
      act: (name: string, b: unknown, h: Record<string, string> = {}) => call('POST', `/api/action/${name}`, { cookie, origin: ORIGIN, 'x-onecrew-csrf': csrf, 'content-type': 'application/json', 'idempotency-key': `${name}-${id}-${++n}-key`, ...h }, b),
    };
  };
  return { root, home, clock, call, as, close: async () => { await site.stop(); s.closeAllConnections(); s.close(); } };
}

test('a new server is set up on its web page with the code it printed, and from then on only GitHub opens it', async () => {
  const s = await server({ setUp: false });
  try {
    const code = setupCode(s.home);
    assert.equal((await s.call('GET', '/')).headers.location, '/app/');
    assert.deepEqual((await s.call('GET', '/api/session')).json().host, { ready: false, unlocked: false });
    const js = { origin: ORIGIN, 'content-type': 'application/json' };
    assert.equal((await s.call('POST', '/api/action/host-first-run', js, { company: 'Evil' })).status, 401, 'nothing without the code');
    assert.equal((await s.call('POST', '/api/action/host-unlock', js, { code: 'AAAA-AAAA-AAAA-AAAA' })).status, 403);
    assert.equal((await s.call('POST', '/api/action/host-unlock', { ...js, origin: 'https://evil.test' }, { code })).status, 403);
    const un = await s.call('POST', '/api/action/host-unlock', js, { code: code.toLowerCase() });
    const set = String(un.headers['set-cookie']);
    assert.match(set, /Secure; HttpOnly; SameSite=Strict/);
    const cookie = set.split(';')[0]!, csrf = (await s.call('GET', '/api/session', { cookie })).json().csrf;
    const go = (b: unknown) => s.call('POST', '/api/action/host-first-run', { ...js, cookie, 'x-onecrew-csrf': csrf }, b);
    assert.match((await go({ company: 'Acme', login: 'acme', email: 'a@acme.test', clientId: CLIENT })).body, /not a person/);
    assert.match((await go({ company: 'Acme', login: 'ghost', email: 'a@acme.test', clientId: CLIENT })).body, /no account named ghost/);
    assert.equal(hostState(s.root).ready, false);
    const done = await go({ company: 'Acme', login: 'boss', email: 'boss@acme.test', clientId: CLIENT });
    assert.equal(done.status, 200, done.body);
    assert.deepEqual(hostState(s.root), { ready: true, clientId: true, owner: 'boss', company: 'Acme' });
    assert.equal(signInRequired(s.root), true, 'a typed id is never enough on a server');
    assert.equal(existsSync(codeFile(s.home)), false, 'the code works once');
    assert.match(execFileSync('git', ['log', '-1', '--format=%an %s'], { cwd: s.root, encoding: 'utf8' }), /boss Set up the company server/);
    assert.equal((await go({ company: 'Again', login: 'boss', email: 'x@acme.test', clientId: CLIENT })).status, 401, 'setup is over');
    assert.match((await s.call('GET', '/')).body, /Sign in with your GitHub/);
    assert.equal((await s.call('GET', '/app/people')).headers.location, '/');
  } finally { await s.close(); }
});

test('the same first setup runs in a terminal on the server', async () => {
  const root = join(tmp('t'), 'company'), home = tmp('home'), out: string[] = [];
  const say = (t: string): void => { out.push(t); };
  mkdirSync(root, { recursive: true });
  assert.equal(await hostCommand(['init', '--company', 'Acme'], root, say, { home, http: github, ask: null }), 1);
  assert.match(out.join('\n'), /--login is needed/);
  const answers: Record<string, string> = { 'Company name: ': 'Acme', "The company owner's GitHub username: ": 'boss', 'Their email address: ': 'boss@acme.test', 'Its client id: ': CLIENT };
  assert.equal(await hostCommand(['init'], root, say, { home, http: github, ask: async (q) => answers[q] ?? '' }), 0, out.join('\n'));
  assert.equal(hostState(root).ready, true);
  out.length = 0;
  await hostCommand(['status'], root, say, { home });
  assert.match(out.join('\n'), /Acme is set up; boss is the owner/);
  assert.equal(await hostCommand(['serve', '--origin', 'http://plain.test', '--cert', 'x', '--key', 'y'], root, say, { home, env: {} }), 1);
  assert.match(out.join('\n'), /must be an https address/);
});

test('each person sees and does only what their authority allows, and nothing of a computer is on the server', async () => {
  const s = await server();
  try {
    propose(s.root, { title: 'Hire a designer', action: 'hiring', sources: [], by: { id: 'boss', kind: 'human' } });
    propose(s.root, { title: 'My proposal', action: 'other', sources: [], by: { id: 'dev', kind: 'human' } });
    const dev = await s.as('dev'), boss = await s.as('boss'), aud = await s.as('aud'), sys = await s.as('sys');
    const people = (await dev.get('/api/people')).json() as { people: { id: string; authority: string }[] };
    assert.equal(people.people.find((p) => p.id === 'boss')!.authority, '', 'a colleague\'s authority is not everyone\'s to read');
    assert.equal(people.people.find((p) => p.id === 'dev')!.authority, 'employee');
    assert.deepEqual((await dev.get('/api/decisions')).json().decisions.map((d: { title: string }) => d.title), ['My proposal']);
    assert.equal((await boss.get('/api/decisions')).json().decisions.length, 2);
    assert.equal((await aud.get('/api/decisions')).json().decisions.length, 2);
    for (const name of ['git', 'status', 'sessions', 'agent-accounts', 'logs', 'qa', 'releases', 'settings', 'constructor']) assert.equal((await boss.get(`/api/${name}`)).status, 404, name);
    for (const name of ['start', 'session-start', 'git-push', 'approve', 'settings-set', 'environment-save', 'release-secret', 'constructor']) assert.equal((await boss.act(name, {})).status, 404, name);
    const asked = await boss.act('release-step', { confirm: true });
    assert.equal(asked.status, 500);
    assert.match(asked.body, /your computer is not connected/, 'the server itself releases nothing');
    for (const name of ['people-add', 'setup-start', 'server-chat-agent', 'server-member', 'server-origin', 'server-repo-add']) {
      assert.equal((await dev.act(name, { confirm: true })).status, 404, `dev ${name}`);
      assert.equal((await aud.act(name, { confirm: true })).status, 404, `aud ${name}`);
    }
    assert.equal((await aud.act('decision-propose', { title: 'x', action: 'other' })).status, 404, 'an auditor changes nothing');
    const mine = (await dev.get('/api/server')).json(), theirs = (await sys.get('/api/server')).json();
    assert.equal(mine.manages, false);
    assert.equal('signIns' in mine, false);
    assert.equal(theirs.manages, true);
    assert.deepEqual((await dev.get('/api/session')).json().host.pages, ['/server', '/pipeline', '/people', '/decisions', '/work']);
    setStatus(s.root, 'dev', 'offboarded');
    assert.equal((await dev.get('/api/people')).status, 401, 'someone who left is out at once');
  } finally { await s.close(); }
});

test('a change is made and committed as the person signed in, whoever the request names, and only from this site', async () => {
  const s = await server();
  try {
    const dev = await s.as('dev'), body = { title: 'Buy a printer', action: 'other', by: 'boss' };
    assert.equal((await dev.act('decision-propose', body, { origin: 'https://evil.test' })).status, 403);
    assert.equal((await dev.act('decision-propose', body, { 'x-onecrew-csrf': 'x'.repeat(43) })).status, 403);
    assert.equal((await dev.act('decision-propose', body, { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await s.call('GET', '/api/people', { cookie: dev.cookie, host: 'evil.test' })).status, 421);
    assert.equal((await s.call('GET', '/api/people', { authorization: `Bearer ${dev.sid}` })).status, 404, 'a bearer token opens the hub\'s own API only');
    const key = { 'idempotency-key': 'the-same-key' };
    assert.equal((await dev.act('decision-propose', body, key)).status, 200);
    assert.equal((await dev.act('decision-propose', body, key)).status, 200);
    const made = list(s.root).filter((d) => d.title === 'Buy a printer');
    assert.equal(made.length, 1, 'a repeated request changes nothing twice');
    assert.equal(made[0]!.proposedBy, 'dev');
    assert.match(execFileSync('git', ['log', '-1', '--format=%an <%ae>'], { cwd: s.root, encoding: 'utf8' }), /^dev <3\+dev@users\.noreply\.github\.com>/);
    assert.match((await dev.act('decision-approve', { id: made[0]!.id, reason: 'mine', confirm: true })).body, /error/, 'nobody approves their own');
    assert.equal(list(s.root).find((d) => d.id === made[0]!.id)!.approval, undefined);
    assert.ok(readAudit(auditFile(s.home)).some((e) => e.who === 'dev' && e.what === 'web decision-propose' && e.outcome === 'ok'));
    assert.equal(verifyAudit(auditFile(s.home)).ok, true);
  } finally { await s.close(); }
});

test('people\'s changes are sent to the company repository, and a push that fails is said and kept', async () => {
  const s = await server();
  try {
    const bare = tmp('bare');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    execFileSync('git', ['remote', 'add', 'origin', bare], { cwd: s.root });
    const dev = await s.as('dev');
    await dev.act('decision-propose', { title: 'Sent', action: 'other' });
    assert.match(execFileSync('git', ['log', '-1', '--format=%s', 'main'], { cwd: bare, encoding: 'utf8' }), /is proposed/);
    execFileSync('git', ['remote', 'set-url', 'origin', join(bare, 'gone')], { cwd: s.root });
    const r = (await dev.act('decision-propose', { title: 'Kept here', action: 'other' })).json();
    assert.match(r.result.lines.join('\n'), /Saved on the server, but not sent/);
    assert.ok(list(s.root).some((d) => d.title === 'Kept here'));
  } finally { await s.close(); }
});

test('the terminal opens for an owner who signed in just now, and a sign-in opens only for the person it belongs to', async () => {
  const s = await server();
  try {
    const dev = await s.as('dev'), boss = await s.as('boss');
    const open = async (p: { cookie: string }, what: string): Promise<string> => (await s.call('GET', `/api/terminal/stream${what ? `?for=${encodeURIComponent(what)}` : ''}`, { cookie: p.cookie })).body;
    for (const what of ['', 'server-github', 'server-chat']) assert.match(await open(dev, what), /not open to you/, what || 'screen');
    assert.match(await open(boss, 'rm -rf'), /not open to you/);
    assert.match(await open(dev, 'my-claude'), /needs Linux|not started as root|not switched on/);
    s.clock.t += 11 * 60_000;
    assert.match(await open(boss, ''), /sign-in from the last 10 minutes/);
    assert.equal((await s.call('POST', '/api/terminal/input', { cookie: boss.cookie, origin: ORIGIN, 'content-type': 'application/json' }, { data: 'x' })).status, 403);
  } finally { await s.close(); }
});

test('a question on the server is answered by the asker\'s own computer when the server has no agent', async () => {
  const s = await server();
  try {
    const dev = await s.as('dev'), home = tmp('laptop');
    const http: Http = async (url, init) => { const r = await s.call(init.method, new URL(url).pathname, init.headers, init.body === undefined ? undefined : JSON.parse(String(init.body))); return { status: r.status, json: async () => r.json() }; };
    assert.deepEqual(new ServerConnection(home).view(), { signedIn: false });
    assert.equal(await answerOnce(s.root, home, { http, answerer: async () => 'x' }), false, 'a computer that is not connected asks nobody');
    mkdirSync(join(home, 'hub', 'remote'), { recursive: true });
    writeFileSync(join(home, 'hub', 'address'), ORIGIN);
    writeFileSync(join(home, 'hub', 'remote', 'crew.acme.test.session'), dev.sid);
    assert.deepEqual(new ServerConnection(home).view(), { address: ORIGIN, signedIn: true });
    assert.equal((await dev.act('chat-ask', { question: 'Who is the owner?' })).json().result.state, 'waiting');
    assert.equal((await dev.get('/api/chat')).json().answers, 'computer');
    let prompt = '';
    await answerOnce(s.root, home, { http, answerer: async (p) => { prompt = p; return 'boss is the owner [2].'; } });
    assert.match(prompt, /boss: Owner, leadership/);
    assert.equal((await dev.get('/api/chat')).json().messages[0].answer, 'boss is the owner [2].');
    assert.deepEqual((await (await s.as('boss')).get('/api/chat')).json().messages, []);
  } finally { await s.close(); }
});

test('people run agents on the server only under an account of their own, and nowhere that cannot keep them apart', () => {
  assert.match(whyNotSeparate('win32')!, /needs Linux/);
  assert.match(whyNotSeparate('linux', 1000)!, /not started as root/);
  assert.equal(whyNotSeparate('linux', 0), null);
  const root = tmp('m'), home = tmp('home');
  addEmployee(root, { id: 'dev', githubId: 3, login: 'dev', email: 'd@acme.test', department: 'eng', position: 'Engineer', authority: 'employee' });
  const no = new Members({ root, home, people: join(home, 'people'), why: () => 'not here' });
  assert.throws(() => no.allow('dev', true, 'boss'), /not here/);
  assert.equal(no.view('dev').allowed, false);
  const m = new Members({ root, home, people: join(home, 'people'), why: () => null });
  assert.throws(() => m.signIn('dev', 'claude'), /not switched on for you/);
  const dev = { id: 'dev', uid: 20001, by: 'boss', at: '' }, l = m.launch(dev, 'claude', ['auth', 'login']);
  assert.deepEqual([l.command, ...l.args], ['setpriv', '--reuid=20001', '--regid=20001', '--clear-groups', '--no-new-privs', '--', 'claude', 'auth', 'login']);
  assert.ok(l.env.HOME!.includes('20001') && l.env.ONECREW_HOME!.includes('20001'));
  process.env.HOST_TEST_VALUE = 'server only';
  try { assert.equal(JSON.stringify(m.launch(dev, 'env', []).env).includes('server only'), false, 'none of the server\'s own environment'); } finally { delete process.env.HOST_TEST_VALUE; }
});
