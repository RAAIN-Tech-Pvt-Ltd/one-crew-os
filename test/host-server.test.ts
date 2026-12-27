import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { companyRecord } from '../src/core/company/home.ts';
import { list, propose } from '../src/core/company/decisions.ts';
import { SignIns } from '../src/core/host/sign-in.ts';
import { addEmployee, resolve, setStatus } from '../src/core/company/people.ts';
import { signInRequired } from '../src/core/company/signin-rule.ts';
import { hostCommand } from '../src/core/host/cli.ts';
import { codeFile, firstRun, hostState, setupCode } from '../src/core/host/first-run.ts';
import { Members, whyNotSeparate, type Launch } from '../src/core/host/members.ts';
import { answerOnce, ServerConnection } from '../src/core/host/relay.ts';
import { auditFile, readAudit, verifyAudit } from '../src/core/hub/audit.ts';
import { createSession, sessionsFile } from '../src/core/hub/sessions.ts';
import type { Http } from '../src/core/hub/signin.ts';
import { RoleStore } from '../src/core/roles/store.ts';
import type { Gh } from '../src/core/host/github-work.ts';
import { saveApp } from '../src/core/host/github-app.ts';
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

async function server(o: { setUp?: boolean; signIns?: SignIns; screen?: () => Launch; http?: Http; gh?: Gh } = {}) {
  const root = join(tmp('co'), 'company'), home = tmp('home'), app = tmp('app');
  writeFileSync(join(app, 'index.html'), '<html lang="en"><body>app</body></html>');
  mkdirSync(root, { recursive: true });
  if (o.setUp !== false) {
    await firstRun(root, home, { company: 'Acme', login: 'boss', email: 'boss@acme.test', clientId: CLIENT }, github);
    for (const [id, gid, authority] of [['dev', 3, 'employee'], ['aud', 5, 'auditor'], ['sys', 6, 'system_administrator']] as const) addEmployee(root, { id, githubId: gid, login: id, email: `${id}@acme.test`, department: 'eng', position: 'Engineer', authority });
  }
  const clock = { t: Date.now() };
  const site = createHosted({ root, home, folder: join(home, 'reports'), origin: ORIGIN, people: join(home, 'people'), appDirs: [app], http: o.http ?? github, ...(o.gh ? { gh: o.gh } : {}), now: () => clock.t, holdMs: 0, chat: { answerer: () => undefined }, ...(o.screen ? { screen: o.screen } : {}), ...(o.signIns ? { signIns: o.signIns } : {}) });
  const s: Server = createServer((q, r) => void site.handle(q, r));
  await new Promise<void>((ok) => { s.listen(0, '127.0.0.1', ok); });
  const port = (s.address() as AddressInfo).port;
  const call = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown): Promise<Reply> => new Promise((ok, no) => {
    const q = request({ port, host: '127.0.0.1', method, path, headers: { host: new URL(ORIGIN).host, ...headers } }, (r) => { let t = ''; r.on('data', (c) => { t += c; }); r.on('end', () => ok({ status: r.statusCode!, body: t, headers: r.headers, json: () => JSON.parse(t) })); });
    q.on('error', no);
    q.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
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
    assert.equal((await s.call('GET', '/app/people')).headers.location, '/?back=%2Fapp%2Fpeople', 'and back to the page afterwards');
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
    assert.match((await dev.get('/api/work')).json().closed, /teams have the company repository/, 'told why, not shown as a failure');
    assert.equal((await boss.get('/api/work')).json().closed, undefined);
    assert.equal((await boss.get('/api/decisions')).json().decisions.length, 2);
    assert.equal((await aud.get('/api/decisions')).json().decisions.length, 2);
    const blocked = async (who: typeof boss): Promise<Record<string, string | undefined>> => Object.fromEntries((await who.get('/api/decisions')).json().decisions.map((d: { title: string; blocked?: string }) => [d.title, d.blocked]));
    assert.deepEqual(await blocked(boss), { 'Hire a designer': undefined, 'My proposal': undefined }, 'one owner is enough to hire');
    assert.match((await blocked(dev))['My proposal']!, /cannot approve it/, 'the page says so before the button does');
    assert.match((await blocked(aud))['My proposal']!, /auditor/);
    for (const name of ['git', 'status', 'sessions', 'agent-accounts', 'logs', 'qa', 'releases', 'settings', 'constructor']) assert.equal((await boss.get(`/api/${name}`)).status, 404, name);
    for (const name of ['start', 'session-start', 'git-push', 'approve', 'settings-set', 'environment-save', 'release-secret', 'constructor']) assert.equal((await boss.act(name, {})).status, 404, name);
    const asked = await boss.act('release-step', { confirm: true });
    assert.equal(asked.status, 400);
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
    assert.deepEqual((await dev.get('/api/session')).json().host.pages, ['/inbox', '/documents', '/access', '/people', '/decisions', '/work', '/pipeline', '/pulls', '/qa', '/quality', '/projects', '/connections', '/briefings', '/jobs', '/agent-runs', '/settings', '/server']);
    const settings = (await dev.get('/api/company-settings')).json();
    assert.deepEqual([settings.mayChange, settings.settings.find((x: { key: string }) => x.key === 'name').value], [false, 'Acme'], 'everyone reads the rules they work under');
    assert.equal((await dev.act('company-setting', { confirm: true, key: 'name', value: 'Mine' })).status, 404);
    assert.match((await sys.act('company-setting', { confirm: true, key: 'name', value: 'Acme Labs' })).body, /Company name: Acme Labs/);
    assert.equal((await boss.get('/api/session')).json().host.company, 'Acme Labs');
    assert.equal((await dev.get('/api/my-runs')).json().allowed, false, 'nobody runs jobs here until it is switched on for them');
    assert.deepEqual([(await dev.get('/api/models')).status, (await boss.get('/api/models')).status], [404, 200]);
    assert.deepEqual((await dev.get('/api/briefings')).json(), { briefings: [], reads: false, mine: [] }, 'only the reports of their own jobs');
    for (const name of ['roles', 'roleruns', 'connections']) assert.equal((await dev.get(`/api/${name}`)).status, 404, `dev ${name}`);
    assert.deepEqual((await dev.get('/api/inbox')).json().items, []);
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

test('an owner signs the server in to GitHub from the page, and nobody else reaches or reads that sign-in', async () => {
  let print: (d: string) => void = () => {}, started = 0;
  const pty = { onData: (f: typeof print) => { print = f; }, onExit: () => {}, write: () => {}, resize: () => {}, kill: () => {} };
  const s = await server({ signIns: new SignIns({ load: async () => ({ spawn: () => { started++; return pty; }, Terminal: class {} }) as never }) });
  try {
    const [boss, dev] = [await s.as('boss'), await s.as('dev')];
    const post = async (who: typeof boss, step: string, what: string, h: Record<string, string> = {}): Promise<Reply> => s.call('POST', `/api/sign-in/${step}?for=${what}`, { cookie: who.cookie, origin: ORIGIN, 'content-type': 'application/json', 'x-onecrew-csrf': (await who.get('/api/session')).json().csrf, ...h }, {});
    assert.equal((await s.call('POST', '/api/sign-in/start?for=server-github', { origin: ORIGIN }, {})).status, 401);
    assert.equal((await post(boss, 'start', 'server-github', { 'x-onecrew-csrf': 'wrong' })).status, 403);
    assert.equal((await post(boss, 'start', 'server-github', { origin: 'https://evil.test' })).status, 403);
    assert.equal((await post(dev, 'start', 'server-github')).json().state, 'failed', 'a member signs in only for themself');
    assert.equal((await post(boss, 'start', 'screen')).json().state, 'failed', 'the terminal is not a sign-in');
    assert.equal(started, 0);
    assert.equal((await post(boss, 'start', 'server-github')).json().state, 'starting');
    print('code: AB12-CD34\r\nOpen this URL to continue in your web browser: https://github.com/login/device\r\n');
    assert.deepEqual((await boss.get('/api/sign-in/view?for=server-github')).json(), { state: 'waiting', url: 'https://github.com/login/device', code: 'AB12-CD34' });
    assert.doesNotMatch((await dev.get('/api/sign-in/view?for=server-github')).body, /AB12/, 'the code belongs to the session that asked');
    assert.equal(started, 1);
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

test('a push cannot change who may do what: it waits, and only the company owner takes it in or refuses it', async () => {
  const s = await server();
  try {
    const bare = tmp('bare'), clone = join(tmp('clone'), 'c');
    const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-c', 'user.name=dev', '-c', 'user.email=dev@acme.test', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    git(tmpdir(), 'init', '-q', '--bare', '-b', 'main', bare);
    git(s.root, 'remote', 'add', 'origin', bare);
    const boss = await s.as('boss'), sys = await s.as('sys'), dev = await s.as('dev');
    await dev.act('decision-propose', { title: 'First', action: 'other' });
    git(tmpdir(), 'clone', '-q', bare, clone);
    const push = (note: string, change: () => void): void => { git(clone, 'pull', '-q', '--rebase'); change(); writeFileSync(join(clone, `${note}.md`), note); git(clone, 'add', '-A'); git(clone, 'commit', '-q', '-m', note); git(clone, 'push', '-q'); };
    const file = join(clone, '.onecrew', 'company', 'employees.json');
    const role = (id: string, authority: string) => (): void => { const r = JSON.parse(readFileSync(file, 'utf8')); r.employees.find((e: { id: string }) => e.id === id).authority = authority; writeFileSync(file, JSON.stringify(r)); };
    const is = (id: string): string => resolve(s.root, id)!.authority;
    const sync = () => boss.act('server-sync', {});
    const held = async (who = boss) => (await who.get('/api/server')).json();

    push('ordinary', () => undefined);
    await sync();
    assert.ok(existsSync(join(s.root, 'ordinary.md')), 'work that gives nobody access comes in by itself');

    push('takeover', role('dev', 'company_owner'));
    assert.match((await sync()).body, /who may do what/);
    assert.equal(is('dev'), 'employee', 'the pushed role is not in force');
    assert.equal((await dev.get('/api/server')).json().sync, undefined, 'only those who run the company see it');
    const first = await held();
    assert.deepEqual(first.sync.held.people, ['dev: role employee becomes company owner']);
    assert.deepEqual([first.mayRule, (await held(sys)).mayRule], [true, false]);
    // Saving something else on the server does not let it in either.
    assert.match((await dev.act('decision-propose', { title: 'Meanwhile', action: 'other' })).body, /not sent to the company repository/);
    assert.equal(is('dev'), 'employee');
    for (const who of [sys, dev]) assert.notEqual((await who.act('server-held-accept', { commit: first.sync.held.commit, confirm: true })).status, 200);

    // A push after the owner looked is not covered by their answer.
    push('more', role('aud', 'company_owner'));
    assert.match((await boss.act('server-held-accept', { commit: first.sync.held.commit, confirm: true })).body, /since you looked/);
    assert.match((await boss.act('server-held-refuse', { commit: first.sync.held.commit, confirm: true })).body, /since you looked/);
    assert.deepEqual([is('dev'), is('aud')], ['employee', 'auditor']);

    await sync();
    assert.equal((await boss.act('server-held-refuse', { commit: (await held()).sync.held.commit, confirm: true })).status, 200);
    assert.deepEqual([is('dev'), is('aud')], ['employee', 'auditor']);
    assert.ok(existsSync(join(s.root, 'takeover.md')) && list(s.root).some((d) => d.title === 'Meanwhile'), 'other work on both sides is kept');
    assert.equal(git(s.root, 'rev-parse', 'HEAD'), git(bare, 'rev-parse', 'main'), 'the repository has the refusal');
    assert.equal(JSON.parse(git(bare, 'show', 'main:.onecrew/company/employees.json')).employees.find((e: { id: string }) => e.id === 'dev').authority, 'employee');
    await sync();
    assert.equal((await held()).sync.held, undefined, 'a refused change does not come back');

    push('promoted', role('dev', 'department_lead'));
    await sync();
    assert.equal((await boss.act('server-held-accept', { commit: (await held()).sync.held.commit, confirm: true })).status, 200);
    assert.equal(is('dev'), 'department_lead');
    for (const what of ['authority.json', 'decisions.json', 'something-new.json']) {
      push(what, () => writeFileSync(join(clone, '.onecrew', 'company', what), '{}'));
      await sync();
      const h = (await held()).sync.held;
      assert.deepEqual(h?.files, [`.onecrew/company/${what}`], what);
      await boss.act('server-held-refuse', { commit: h.commit, confirm: true });
    }
    assert.equal(existsSync(join(s.root, '.onecrew', 'company', 'something-new.json')), false);
  } finally { await s.close(); }
});

/** Everything the server offers, and who has it. A page or action added to the server fails here until someone says who it is for. */
test('what each authority may read and do on the server is exactly this', async () => {
  const s = await server();
  try {
    addEmployee(s.root, { id: 'lead', githubId: 7, login: 'lead', email: 'l@acme.test', department: 'eng', position: 'Lead', authority: 'department_lead' });
    addEmployee(s.root, { id: 'po', githubId: 8, login: 'po', email: 'p@acme.test', department: 'eng', position: 'PO', authority: 'project_owner' });
    const EVERYONE = ['access', 'documents', 'briefings', 'chat', 'chat-follow', 'chat-links', 'chat-source', 'company-settings', 'decisions', 'github-checks', 'github-deployments', 'github-places', 'github-projects', 'github-qa', 'github-qa-found', 'github-quality', 'github-releases', 'github-repos', 'github-work', 'inbox', 'my-conversation', 'my-conversations', 'my-day', 'my-runs', 'my-settings', 'people', 'pipeline', 'server', 'work'];
    const RECORDS = ['connections', 'roleruns', 'roles'], POSTS = ['social-accounts', 'social-post', 'social-posts'];
    const RUNS = ['chat-apps', 'models', 'models-explain', 'setup', 'setup-parts', 'team-work', 'update'], SEES = ['access-person'], OWNS = ['access-drive', 'access-backup'];
    const reads = async (id: string): Promise<string[]> => { const p = await s.as(id), out: string[] = []; for (const n of [...EVERYONE, ...RECORDS, ...POSTS, ...RUNS, ...SEES, ...OWNS]) if ((await p.get(`/api/${n}`)).status !== 404) out.push(n); return out.sort(); };
    const all = (...l: string[][]): string[] => l.flat().sort();
    assert.deepEqual(await reads('dev'), all(EVERYONE), 'an employee');
    assert.deepEqual(await reads('lead'), all(EVERYONE, POSTS), 'a department lead');
    assert.deepEqual(await reads('po'), all(EVERYONE, POSTS), 'a project owner');
    assert.deepEqual(await reads('aud'), all(EVERYONE, RECORDS, POSTS, SEES), 'an auditor');
    assert.deepEqual(await reads('sys'), all(EVERYONE, RECORDS, POSTS, RUNS, SEES), 'an administrator');
    assert.deepEqual(await reads('boss'), all(EVERYONE, RECORDS, POSTS, RUNS, SEES, OWNS), 'the owner');
    // Nobody but those who run the company has an action that no one else has here; what is new shows up as a difference.
    const does = async (id: string): Promise<Set<string>> => new Set(((await (await s.as(id)).get('/api/session')).json().actions as { name: string }[]).map((a) => a.name));
    const own = ['chat-ask', 'chat-clear', 'chat-stop', 'chat-link', 'connect-mine', 'conversation-delete', 'job-copy', 'job-edit', 'job-new', 'job-new-words', 'job-set', 'job-template-hide', 'job-template-remove', 'job-template-save', 'job-template-share', 'job-try', 'job-undo', 'job-use', 'job-use-set', 'my-results', 'my-time', 'my-words', 'report-read', 'report-send'];
    const dev = await does('dev'), aud = await does('aud'), lead = await does('lead'), boss = await does('boss'), sys = await does('sys');
    const answers = ['access-apart', 'access-end', 'access-give', 'decision-approve', 'decision-propose', 'decision-reject', 'document-move', 'document-save', 'github-deploy', 'github-issue', 'github-place', 'github-place-test', 'github-qa-setup', 'github-qa-test', 'github-release', 'github-rerun', 'github-workflow', 'inbox-done', 'inbox-pause', 'inbox-reject', 'inbox-resume', 'inbox-return'];
    const more = (a: Set<string>, b: Set<string>): string[] => [...a].filter((x) => !b.has(x)).sort();
    for (const n of own) assert.ok(aud.has(n), n);
    assert.deepEqual(more(dev, aud), answers, 'an auditor answers and changes nothing');
    assert.deepEqual(more(aud, dev), ['access-read'], 'who sees everyone\'s access may have it read again, which changes nothing');
    assert.ok(more(lead, dev).every((n) => n.startsWith('social-')) && !lead.has('social-connect') && !lead.has('social-app'), more(lead, dev).join());
    assert.deepEqual(more(boss, sys), ['access-accept', 'access-answer', 'access-check', 'access-hide', 'backup-now', 'backup-start', 'backup-test', 'drive-apply', 'drive-end', 'drive-give', 'drive-undo', 'offboard-finish', 'offboard-start', 'repo-access-change', 'repo-give', 'server-held-accept', 'server-held-refuse', 'staff-move'], 'only the owner decides on access');
    assert.deepEqual(more(sys, boss), []);
    for (const n of ['people-add', 'people-move', 'people-contact', 'hiring-rule', 'company-setting', 'connect-start', 'connect-remove', 'chat-app-connect', 'chat-app-remove', 'chat-app-test', 'server-drive', 'server-member', 'role', 'role-custom', 'setup-start']) for (const who of [dev, aud, lead]) assert.ok(boss.has(n) && !who.has(n), n);
  } finally { await s.close(); }
});

test('the terminal asks an owner whose sign-in is old to confirm, without signing them out, and a sign-in opens only for the person it belongs to', async () => {
  const s = await server();
  try {
    const dev = await s.as('dev'), boss = await s.as('boss');
    const open = async (p: { cookie: string }, what: string): Promise<string> => (await s.call('GET', `/api/terminal/stream${what ? `?for=${encodeURIComponent(what)}` : ''}`, { cookie: p.cookie })).body;
    for (const what of ['', 'server-github', 'server-chat']) assert.match(await open(dev, what), /not open to you/, what || 'screen');
    assert.match(await open(boss, 'rm -rf'), /not open to you/);
    assert.match(await open(dev, 'my-claude'), /needs Linux|not started as root|not switched on/);
    s.clock.t += 13 * 3_600_000;
    assert.match(await open(boss, ''), /^event: confirm\n.*Confirm it is you/);
    assert.equal((await boss.get('/api/session')).status, 200, 'still signed in');
    assert.equal((await boss.act('company-setting', { key: 'terminal-sign-in', value: 'never', confirm: true })).status, 200);
    const { sessionRule } = await import('../src/core/hub/session-rule.ts');
    assert.equal(sessionRule(s.root).fresh, Infinity);
    assert.equal((await s.call('POST', '/api/terminal/input', { cookie: boss.cookie, origin: ORIGIN, 'content-type': 'application/json' }, { data: 'x' })).status, 403);
  } finally { await s.close(); }
});

test('a company with its own GitHub app signs people in with one press, and only the browser that left comes back in', async () => {
  const asked: { url: string; body?: unknown }[] = [];
  let id = 3;
  const s = await server({ http: async (url, init) => {
    asked.push({ url, body: init.body });
    if (url.endsWith('/login/oauth/access_token')) return { status: 200, json: async () => ({ access_token: 'gho_x' }) };
    if (url === 'https://api.github.com/user') return { status: 200, json: async () => ({ id, login: 'dev' }) };
    return github(url, init);
  } });
  try {
    const form = { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' };
    assert.doesNotMatch((await s.call('GET', '/')).body, /Use a code instead/, 'without an app there is only the code');
    mkdirSync(join(s.home, 'host'), { recursive: true });
    saveApp(s.home, { id: 7, slug: 'acme-crew', clientId: CLIENT, clientSecret: 'made-up', pem: 'made-up', owner: 'acme', at: '2026-12-27' });
    assert.match((await s.call('GET', '/?back=/app/people')).body, /name="back" value="\/app\/people"[^]*Use a code instead/);
    const leave = async (back: string) => {
      const r = await s.call('POST', '/signin', form, `back=${encodeURIComponent(back)}`), to = new URL(String(r.headers.location));
      return { status: r.status, to, state: to.searchParams.get('state')!, cookie: String(r.headers['set-cookie']).split(';')[0]! };
    };
    const back = (state: string, cookie?: string, more = '&code=abc') => s.call('GET', `/connect/person?here=1&state=${state}${more}`, cookie ? { cookie } : {});
    const a = await leave('/app/people');
    assert.deepEqual([a.status, a.to.origin + a.to.pathname, a.to.searchParams.get('code_challenge_method')], [303, 'https://github.com/login/oauth/authorize', 'S256']);
    assert.equal((await back(a.state)).status, 403, 'a link alone signs nobody in');
    const in_ = await back(a.state, a.cookie);
    assert.deepEqual([in_.status, in_.headers.location], [303, '/app/people']);
    const session = [in_.headers['set-cookie']].flat().find((c) => c!.startsWith('__Host-onecrew-hub='))!;
    assert.match(session, /Secure; HttpOnly; SameSite=Strict; Max-Age=2592000/);
    assert.equal((await s.call('GET', '/api/session', { cookie: session.split(';')[0]! })).json().host.you, 'dev');
    assert.equal((await back(a.state, a.cookie)).status, 403, 'it works once');
    for (const evil of ['https://evil.test', '//evil.test', '/app/../signout', '/app/x"onload=']) { const e = await leave(evil); assert.equal((await back(e.state, e.cookie)).headers.location, '/', evil); s.clock.t += 61_000; }
    const no = await leave('/app/people');
    assert.match((await back(no.state, no.cookie, '&error=access_denied')).body, /not approved on GitHub/);
    id = 99;
    const stranger = await leave('/app/people'), refused = await back(stranger.state, stranger.cookie);
    assert.equal(refused.status, 403);
    assert.match(refused.body, /not an active employee/);
    assert.doesNotMatch(String(refused.headers['set-cookie']), /onecrew-hub=[\w-]{20}/);
  } finally { await s.close(); }
});

test('a person sees only their own sign-ins and ends all but the one they use', async () => {
  const s = await server();
  try {
    const dev = await s.as('dev'), other = await s.as('dev'), boss = await s.as('boss');
    assert.deepEqual((await dev.get('/api/my-sign-ins')).json().signIns.map((x: { here: boolean }) => x.here), [true, false]);
    assert.equal((await dev.act('sign-out-others', {})).status, 409);
    assert.equal((await dev.act('sign-out-others', { confirm: true })).status, 200);
    assert.deepEqual([(await dev.get('/api/session')).status, (await other.get('/api/session')).status, (await boss.get('/api/session')).status], [200, 401, 200]);
  } finally { await s.close(); }
});

test('the company owner closes a repository on the server\'s page; an administrator only sees who can open it', async () => {
  const teams: Record<string, string> = { dev: 'push' }, wrote: string[] = [];
  const gh: Gh = async (method, path) => {
    if (method === 'DELETE') { wrote.push(path); delete teams.dev; return {}; }
    return path.includes('/teams') ? Object.entries(teams).map(([slug, permission]) => ({ slug, permission })) : path.includes('/collaborators') ? [] : path.startsWith('orgs/') ? { default_repository_permission: 'none' } : { private: true };
  };
  const s = await server({ gh });
  try {
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/acme-os.git'], { cwd: s.root });
    const boss = await s.as('boss'), sys = await s.as('sys'), dev = await s.as('dev');
    const change = { repo: 'acme/acme-os', kind: 'team', who: 'dev', from: 'write', to: 'none', confirm: true };
    assert.equal((await dev.get('/api/repo-access')).status, 404);
    const seen = (await sys.get('/api/repo-access')).json();
    assert.deepEqual([seen.mayChange, seen.access.company, seen.access.findings.length], [false, true, 1]);
    for (const p of [dev, sys]) assert.equal((await p.act('repo-access-change', change)).status, 404);
    assert.equal((await boss.act('repo-access-change', { ...change, confirm: false })).status, 409);
    assert.notEqual((await boss.act('repo-access-change', { ...change, repo: 'other/repo' })).status, 200, 'only the company\'s own repositories');
    assert.deepEqual(wrote, []);
    const done = await boss.act('repo-access-change', change);
    assert.equal(done.status, 200, done.body);
    assert.deepEqual(wrote, ['orgs/acme/teams/dev/repos/acme/acme-os']);
    assert.equal((await boss.get('/api/repo-access')).json().access.findings.length, 0);
    assert.match(readFileSync(join(s.home, 'hub', 'audit.jsonl'), 'utf8'), /repository access.*acme\/acme-os: team dev write to none/);
  } finally { await s.close(); }
});

test('a permission taken away closes a terminal that is open already', async () => {
  // It draws something first, as every real screen does; a silent program is in shell-pty.test.ts.
  const s = await server({ screen: () => ({ command: process.execPath, args: ['-e', "console.log('up'); process.stdin.resume()"], env: process.env, cwd: tmpdir() }) });
  try {
    const sys = await s.as('sys'), csrf = (await sys.get('/api/session')).json().csrf as string;
    const type = () => s.call('POST', '/api/terminal/input', { cookie: sys.cookie, origin: ORIGIN, 'x-onecrew-csrf': csrf, 'content-type': 'application/json' }, { data: 'x' });
    const stream = sys.get('/api/terminal/stream');
    for (let i = 0; i < 100 && (await type()).status !== 204; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal((await type()).status, 204);
    const file = companyRecord(s.root, 'employees.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"system_administrator"', '"employee"'));
    const no = await type();
    assert.deepEqual([no.status, no.body], [403, 'that terminal is not open to you']);
    await stream;
    assert.equal((await type()).status, 409, 'the program is gone');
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
    assert.match(prompt, /boss: Owner, Leadership/);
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

test('the server opens on the Inbox, where the owner and an auditor see every item and anyone else only what they may answer', async () => {
  const s = await server();
  try {
    const st = new RoleStore(s.root, s.home), state = st.load();
    st.save({ ...state, items: [{ id: 'I-1', findingId: '', role: 'qa', title: 'A note for the owner', severity: 'low', kind: 'notify', status: 'open', createdAt: 1, updatedAt: 1 } as never] });
    const dev = await s.as('dev'), boss = await s.as('boss'), aud = await s.as('aud');
    assert.equal((await s.call('GET', '/', { cookie: boss.cookie })).headers.location, '/app/inbox');
    const titles = (r: Reply): string[] => r.json().items.map((i: { title: string }) => i.title);
    assert.deepEqual(titles(await boss.get('/api/inbox')), ['A note for the owner']);
    assert.deepEqual(titles(await aud.get('/api/inbox')), ['A note for the owner']);
    assert.deepEqual(titles(await dev.get('/api/inbox')), []);
    const no = await dev.act('inbox-done', { id: 'I-1' });
    assert.equal(no.status, 400);
    assert.match(no.body, /not yours to answer/);
    assert.equal((await aud.act('inbox-done', { id: 'I-1' })).status, 404, 'an auditor answers nothing');
    // A finding on one's own computer may have the same number as an item here.
    for (const p of [boss, aud]) assert.match((await p.act('inbox-approve', { id: 'I-1', computer: 'laptop', confirm: true })).body, /not connected/);
    assert.match((await aud.act('inbox-approve', { id: 'I-1', confirm: true })).body, /not connected/, 'without a computer an auditor still answers nothing here');
    assert.deepEqual(titles(await boss.get('/api/inbox')), ['A note for the owner']);
    for (const name of ['briefings', 'roles', 'roleruns', 'connections']) assert.equal((await boss.get(`/api/${name}`)).status, 200, name);
    assert.equal((await boss.act('scope', {})).status, 404);
    for (const name of ['role', 'role-setup', 'connection', 'role-run', 'role-repositories', 'server-drive']) for (const p of [dev, aud]) assert.equal((await p.act(name, { confirm: true })).status, 404, name);
    assert.match((await boss.act('role', { name: 'ceo', on: true })).body, /runs on this server/);
    const ceo = (await boss.get('/api/roles')).json().roles.find((r: { name: string }) => r.name === 'ceo');
    assert.equal(ceo.state, 'on');
    assert.equal(ceo.elsewhere, undefined);
    assert.ok(ceo.next > Date.now() - 1000);
    assert.equal((await boss.get('/api/roles')).json().roles.find((r: { name: string }) => r.name === 'developer').agent, false, 'it works through a coding agent, and none is signed in');
    assert.match((await boss.act('role-setup', { name: 'product-manager', repositories: ['someone/else'] })).body, /not one of the company's repositories/);
    assert.match((await boss.act('role-setup', { name: 'cpo', objectives: 'Ten customers' })).body, /choose at least one repository/);
    assert.match((await boss.act('role-repositories', { repositories: ['else/where'] })).body, /not one of the company/);
    for (const name of ['github-issue', 'github-release', 'github-workflow', 'github-rerun']) assert.equal((await aud.act(name, { confirm: true })).status, 404, `an auditor: ${name}`);
    assert.equal((await dev.act('github-release', {})).status, 409, 'publishing is confirmed');
    assert.match((await dev.act('github-release', { confirm: true, repo: 'acme/shop' })).body, /not one your teams have/);
    assert.deepEqual((await dev.get('/api/github-repos')).json().repos, []);
    const host = (await boss.get('/api/session')).json().host;
    for (const page of ['/pulls', '/qa', '/pipeline', '/inbox', '/briefings', '/roles', '/runs', '/connections', '/setup']) assert.ok(host.pages.includes(page), page);
    assert.ok(host.pages.includes('/posts'), 'posts are on the server itself');
    assert.equal((await boss.act('inbox-done', { id: 'I-1' })).status, 200);
    assert.deepEqual(titles(await boss.get('/api/inbox')), []);
  } finally { await s.close(); }
});
