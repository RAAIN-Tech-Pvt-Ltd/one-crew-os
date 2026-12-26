// The Access and Documents pages of a company server, over HTTP and from the terminal: each person gets what the rules give them and no more.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { documentsCommand } from '../src/core/company/access-cli.ts';
import { approve } from '../src/core/company/decisions.ts';
import { addEmployee, employees, resolve } from '../src/core/company/people.ts';
import { StandInDrive } from '../src/core/drive/standin.ts';
import { FOLDER } from '../src/core/drive/api.ts';
import { readConfig, writeConfig } from '../src/core/drive/layout.ts';
import { hostCommand } from '../src/core/host/cli.ts';
import { firstRun } from '../src/core/host/first-run.ts';
import { auditFile, readAudit } from '../src/core/hub/audit.ts';
import { createSession, sessionsFile } from '../src/core/hub/sessions.ts';
import type { Http } from '../src/core/hub/signin.ts';
import { reports } from '../src/core/results/server.ts';
import { accessApi } from '../src/web/access-api.ts';
import { createHosted } from '../src/web/hosted.ts';

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), `crew-acc-${p}-`)), ORIGIN = 'https://crew.acme.test';
const github: Http = async () => ({ status: 200, json: async () => ({ id: 1, login: 'boss', type: 'User' }) });
async function company() {
  const root = join(tmp('co'), 'company'), home = tmp('home');
  mkdirSync(root, { recursive: true });
  await firstRun(root, home, { company: 'Acme', login: 'boss', email: 'boss@acme.test', clientId: 'Iv1.abc123def456' }, github);
  for (const [id, gid, authority, department] of [['dev', 3, 'employee', 'Engineering'], ['fin', 4, 'department_lead', 'Finance'], ['aud', 5, 'auditor', 'Finance'], ['sys', 6, 'system_administrator', 'Operations']] as const) addEmployee(root, { id, githubId: gid, login: id, email: `${id}@acme.test`, department, position: 'x', authority });
  const put = (p: string, t: string): void => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), t); };
  put('finance/budget.md', '# Budget\nSee [leave](../policies/leave.md).\n'); put('policies/leave.md', '# Leave\nTwenty days.\n');
  const git = (...a: string[]): string => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  git('add', '-A'); git('commit', '-qm', 'one');
  return { root, home, git };
}
async function server() {
  const { root, home, git } = await company(), app = tmp('app'), clock = { t: Date.now() };
  writeFileSync(join(app, 'index.html'), '<html lang="en"><body>app</body></html>');
  const site = createHosted({ root, home, folder: join(home, 'reports'), origin: ORIGIN, people: join(home, 'people'), appDirs: [app], http: github, gh: async () => { throw new Error('no GitHub here'); }, now: () => clock.t, holdMs: 0, chat: { answerer: () => undefined } } as Parameters<typeof createHosted>[0]);
  const s: Server = createServer((q, r) => void site.handle(q, r));
  await new Promise<void>((ok) => { s.listen(0, '127.0.0.1', ok); });
  const port = (s.address() as AddressInfo).port;
  const call = (method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<{ status: number; body: string; json: () => any }> => new Promise((ok, no) => {
    const q = request({ port, host: '127.0.0.1', method, path, headers: { host: new URL(ORIGIN).host, ...headers } }, (r) => { let t = ''; r.on('data', (c) => { t += c; }); r.on('end', () => ok({ status: r.statusCode!, body: t, json: () => JSON.parse(t) })); });
    q.on('error', no); q.end(body === undefined ? undefined : JSON.stringify(body));
  });
  let n = 0;
  const as = (id: string) => {
    const bearer = { authorization: `Bearer ${createSession(sessionsFile(home), resolve(root, id)!, clock.t)}` };
    const get = (p: string) => call('GET', `/api/app/read/${p}`, bearer), act = (name: string, b: object) => call('POST', `/api/app/do/${name}`, { ...bearer, 'content-type': 'application/json', 'idempotency-key': `key-${name}-${++n}` }, { confirm: true, ...b });
    /** The same person's own computer, as the terminal reaches the server. */
    const view = { address: () => ORIGIN, take: async <T>(m: 'GET' | 'POST', path: string, b?: unknown): Promise<T> => { const r = m === 'GET' ? await get(path.slice(5)) : await act(path.slice(3), b as object); if (r.status !== 200) throw new Error((() => { try { return r.json().error; } catch { return r.body; } })()); return r.json(); } };
    return { get, act, cli: async (...a: string[]) => { const out: string[] = []; const code = await documentsCommand(a, tmp('elsewhere'), (t) => out.push(t), { view, onServer: false }); return { code, text: out.join('\n') }; } };
  };
  return { root, home, git, as, close: async () => { await site.stop(); s.closeAllConnections(); s.close(); } };
}

test('each person opens, changes and moves only what the rules give them', async () => {
  const s = await server();
  try {
    const boss = s.as('boss'), dev = s.as('dev'), fin = s.as('fin'), sys = s.as('sys'), aud = s.as('aud');
    for (const p of [dev, fin, sys, aud]) {
      assert.deepEqual((await p.get('documents')).json().documents, []);
      assert.match((await p.get('document?path=finance/budget.md')).body, /does not exist, or you may not open it/);
      assert.match((await p.get('document-file?path=finance/budget.md')).body, /does not exist, or you may not open it/);
      assert.notEqual((await p.act('access-give', { path: 'finance', to: 'everyone', level: 'view' })).status, 200);
      assert.equal((await p.get('access-drive')).status, 404);
      assert.equal((await p.get('access-backup?file=x')).status, 404);
      for (const a of ['staff-move', 'backup-start', 'drive-apply', 'offboard-start']) assert.equal((await p.act(a, {})).status, 404, a);
    }
    assert.equal((await dev.get('access-person?id=boss')).status, 404, 'what others reach is not everyone\'s to read');
    assert.deepEqual((await dev.get('access')).json().rules, []);
    assert.equal((await dev.get('access')).json().staff, undefined);
    assert.equal((await boss.act('access-give', { path: 'finance', to: 'department:Finance', level: 'manage' })).status, 200);
    assert.match(s.git('log', '-1', '--format=%an %s'), /^boss The Finance department may manage finance/);
    // The lead of Finance decides on finance alone, and sees the rules there alone.
    assert.equal((await fin.act('access-give', { path: 'finance', to: 'person:dev', level: 'view' })).status, 200);
    assert.notEqual((await fin.act('access-give', { path: 'policies', to: 'person:fin', level: 'view' })).status, 200);
    assert.deepEqual((await dev.get('documents')).json().documents.map((d: { path: string }) => d.path), ['finance/budget.md']);
    assert.match((await dev.get('access')).json().mine.documents[0].why, /dev: given by fin on/);
    const d = (await fin.get('document?path=finance/budget.md')).json();
    assert.notEqual((await dev.act('document-save', { path: 'finance/budget.md', text: 'x', hash: d.hash })).status, 200);
    assert.equal((await fin.act('document-save', { path: 'finance/budget.md', text: `${d.text}More.\n`, hash: d.hash })).status, 200);
    assert.match(s.git('log', '-1', '--format=%an'), /^fin/);
    // An auditor of the Finance department reads what the rule opens and changes nothing.
    assert.equal((await aud.get('documents')).json().changes, false);
    assert.equal((await aud.act('document-save', { path: 'finance/x.md', text: 'x' })).status, 404);

    // The terminal of each person's computer goes through the same checks.
    assert.match((await dev.cli('documents')).text, /^view +finance\/budget\.md$/);
    const to = tmp('pull');
    assert.match((await dev.cli('documents', 'pull', '--to', to)).text, /1 document\(s\) downloaded/);
    assert.ok(existsSync(join(to, 'finance/budget.md')) && !existsSync(join(to, 'policies')));
    writeFileSync(join(to, 'finance/budget.md'), 'mine');
    assert.match((await dev.cli('documents', 'pull', '--to', to)).text, /left alone: finance\/budget\.md/);
    assert.equal(readFileSync(join(to, 'finance/budget.md'), 'utf8'), 'mine');
    assert.match((await dev.cli('documents', 'move', 'finance', 'x')).text, /may not move/);
    assert.match((await boss.cli('documents', 'move', 'policies', 'company/policies')).text, /1 file\(s\) move; links are put right in 1 document.*\n.*Add --yes/);
    assert.equal((await boss.cli('documents', 'move', 'policies', 'company/policies', '--yes')).code, 0);
    assert.match(readFileSync(join(s.root, 'finance/budget.md'), 'utf8'), /\(\.\.\/company\/policies\/leave\.md\)/);
    const rule = (await boss.get('access')).json().rules.find((r: { words: string }) => r.words === 'dev').id;
    assert.equal((await boss.cli('access', 'end', rule)).code, 0);
    assert.deepEqual((await dev.get('documents')).json().documents, []);
    assert.ok(readAudit(auditFile(s.home)).some((e) => e.what === 'document access' && e.who === 'fin'));
  } finally { await s.close(); }
});

test('staff records leave the repository from the page, and a restore on a new server brings them back', async () => {
  const s = await server();
  try {
    const boss = s.as('boss');
    assert.equal((await boss.act('staff-move', {})).status, 200);
    assert.doesNotMatch(s.git('ls-files'), /employees\.json/);
    assert.ok((await boss.get('people')).json().people.length === 5, 'everything works from the store');
    const on = (await boss.act('backup-start', {})).json().result, key = on.lines[0] as string;
    assert.match(key, /^ocrk-/);
    assert.doesNotMatch(JSON.stringify(readAudit(auditFile(s.home))), new RegExp(key.slice(5, 30)));
    assert.match((await boss.act('backup-test', { key })).json().result.said, /5 people/);
    assert.equal((await boss.act('backup-test', { key: 'ocrk-nope' })).status >= 400, true);
    const file = (await boss.get('access')).json().backups.files[0].file, b = (await boss.get(`access-backup?file=${file}`)).json();
    const at = join(tmp('usb'), file), root2 = join(tmp('new'), 'company'), home2 = tmp('home2'), out: string[] = [];
    writeFileSync(at, Buffer.from(b.data, 'base64'));
    mkdirSync(root2, { recursive: true });
    assert.equal(await hostCommand(['restore', at], root2, (t) => out.push(t), { home: home2, ask: async () => 'n' }), 1);
    assert.equal(await hostCommand(['restore', at], root2, (t) => out.push(t), { home: home2, ask: async (q) => (q.startsWith('Recovery') ? key : 'y') }), 0, out.join('\n'));
    assert.equal(employees(root2).length, 5);
    assert.equal(await hostCommand(['restore', at], root2, (t) => out.push(t), { home: home2, ask: null }), 1);
    assert.match(out.at(-1)!, /never given on the command line/);
  } finally { await s.close(); }
});

test('the Drive changes only as the owner approved it, changes from outside are found and told, and someone leaving loses everything', async () => {
  const { root, home } = await company(), api = new StandInDrive(undefined, [{ type: 'domain', role: 'writer', domain: 'acme.test' }]), top = api.root();
  const hr = await api.create(top.id, 'HR', FOLDER), clock = { t: Date.now() }, stopped: string[] = [];
  writeConfig(root, { ...readConfig(root), backend: 'google', root: top.id, folders: { company: top.id } });
  const ran: string[][] = [], a = accessApi({ root, home, now: () => clock.t, gh: async () => { throw new Error('no GitHub'); }, save: () => [], jobs: (id) => id === 'dev', stopJobs: (id) => { stopped.push(id); }, drive: () => api,
    run: async (args) => { ran.push(args); const { setStatus } = await import('../src/core/company/people.ts'); setStatus(root, 'dev', 'offboarded'); return { ok: true, out: 'gone' }; } });
  const boss = a.forPerson(resolve(root, 'boss')!), plan = async (q = '') => (await boss.endpoints['access-drive']!(new URLSearchParams(q))) as any;
  const places = { [hr.id]: 'hr' }, p = (await plan(`places=${JSON.stringify(places)}`)).plan;
  assert.equal((await api.children(top.id)).length, 1, 'looking changed nothing');
  await assert.rejects(async () => boss.actions['drive-apply']!.run({ hash: 'x', places }), /changed since you looked/);
  await boss.actions['drive-apply']!.run({ hash: p.hash, places });
  await assert.rejects(async () => boss.actions['drive-apply']!.run({ hash: p.hash, places }), /right now/);
  for (let i = 0; i < 100 && (await plan()).job?.state === 'working'; i++) await new Promise((r) => setTimeout(r, 20));
  const after = await plan();
  assert.deepEqual([after.job.failed, after.plan.steps, after.undo], [[], [], true]);
  assert.equal((await api.file(hr.id))!.parents[0], readConfig(root).folders.hr);

  await a.daily();
  assert.ok(!reports(home, 'boss').length, 'nothing differs, so nobody is told');
  await api.grant(readConfig(root).folders.finance!, { type: 'anyone', role: 'reader' });
  clock.t += 25 * 3_600_000;
  await a.daily();
  assert.match(reports(home, 'boss').at(-1)!.lines.join(), /Stop sharing Finance with anyone with the link/);
  assert.equal(reports(home, 'dev').length, 0);

  await boss.actions['access-give']!.run({ path: 'policies', to: 'person:dev', level: 'view' });
  await boss.actions['offboard-start']!.run({ id: 'dev' });
  await assert.rejects(async () => boss.actions['offboard-finish']!.run({ id: 'dev' }), /not approved yet/);
  assert.equal(ran.length, 0);
  const d = ((await boss.endpoints.access!(new URLSearchParams())) as any).leaving[0].decision;
  approve(root, d, { id: 'fin', kind: 'human' }, 'They found another job');
  assert.match(((await boss.actions['offboard-finish']!.run({ id: 'dev' })) as { said: string }).said, /nothing in their name remains/);
  assert.deepEqual([ran[0], stopped], [['company', 'people', 'offboard', 'dev', '--decision', d], ['dev']]);
  assert.ok(!((await boss.endpoints.access!(new URLSearchParams())) as any).rules.length);
});

test('with no company set up, the terminal says how to begin instead of refusing', async () => {
  const out: string[] = [];
  for (const what of ['documents', 'access']) assert.equal(await documentsCommand([what], tmp('none'), (t) => out.push(t), { view: { address: () => undefined, take: () => Promise.reject(new Error('no server')) }, api: () => { throw new Error('GitHub is not asked'); } }), 0);
  assert.ok(out.length === 2 && out.every((t) => /company setup.*host connect/.test(t)));
});
