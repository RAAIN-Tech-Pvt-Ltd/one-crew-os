// Access outside OneCrew, given and ended from one place: the company Drive and GitHub, for people with any email address.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { documentsCommand } from '../src/core/company/access-cli.ts';
import { accessDesk } from '../src/core/company/access-desk.ts';
import { addDepartment } from '../src/core/company/departments.ts';
import { addEmployee, importSnapshot, resolve, type Resolved } from '../src/core/company/people.ts';
import type { RepoCall } from '../src/core/company/repo-access.ts';
import { FOLDER } from '../src/core/drive/api.ts';
import { companyLayout } from '../src/core/drive/grants.ts';
import { readConfig, writeConfig } from '../src/core/drive/layout.ts';
import { StandInDrive } from '../src/core/drive/standin.ts';
import { applyDrive, planDrive } from '../src/core/drive/structure.ts';
import { employees } from '../src/core/company/people.ts';

const DAY = 86_400_000, T0 = Date.parse('2026-12-27T09:00:00Z');
type Level = 'pull' | 'push' | 'maintain' | 'admin';
/** GitHub with an organization of repositories; `noTeams` is the answer an app gets that may not read a repository's teams. */
function gitHub(o: { noTeams?: boolean } = {}) {
  const people = { 'acme/shop': { dev: 'admin', stranger: 'push' }, 'acme/site': {} } as Record<string, Record<string, Level>>, ids: Record<string, number> = { boss: 1, dev: 3, kim: 4, lee: 5, stranger: 99 }, wrote: string[] = [];
  const call: RepoCall = async (method, path, body) => {
    const p = path.split('?')[0]!, repo = /^repos\/(acme\/\w+)/.exec(p)?.[1] ?? '', who = /collaborators\/([\w-]+)$/.exec(p)?.[1];
    if (method !== 'GET') {
      wrote.push(`${method} ${p}`);
      if (!who) throw new Error(`unexpected ${method} ${path}`);
      if (method === 'DELETE') delete people[repo]![who]; else people[repo]![who] = (body as { permission: Level }).permission;
      return {};
    }
    if (p === 'orgs/acme') return { default_repository_permission: 'none' };
    if (p === 'orgs/acme/repos') return Object.keys(people).map((full_name) => ({ full_name, private: true, default_branch: 'main' }));
    if (p === 'orgs/acme/members') return ['boss', 'dev', 'kim', 'lee'].map((login) => ({ login, id: ids[login] }));
    if (p === `repos/${repo}`) return { private: true };
    if (p === `repos/${repo}/teams`) { if (o.noTeams) throw new Error('GitHub refused GET teams: Resource not accessible by integration (HTTP 403)'); return repo === 'acme/shop' ? [{ slug: 'web', permission: 'push' }] : []; }
    if (p === `repos/${repo}/collaborators`) return Object.entries(people[repo]!).map(([login, role_name]) => ({ login, id: ids[login], role_name: ({ pull: 'read', push: 'write' } as Record<string, string>)[role_name] ?? role_name }));
    if (p.includes('/rules/')) return [];
    if (p.includes('/branches/')) return { protected: true };
    throw new Error(`unexpected ${path}`);
  };
  return { people, wrote, call };
}
async function company(o: { noTeams?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'crew-desk-')), home = mkdtempSync(join(tmpdir(), 'crew-desk-home-')), clock = { t: T0 }, told: string[] = [];
  const add = (id: string, githubId: number, email: string, department: string, authority: 'company_owner' | 'employee' = 'employee'): unknown => addEmployee(root, { id, githubId, login: id, email, department, position: 'x', authority });
  add('boss', 1, 'boss@acme.test', 'Leadership', 'company_owner'); add('dev', 3, 'dev@gmail.com', 'Engineering'); add('kim', 4, '4+kim@users.noreply.github.com', 'Engineering'); add('lee', 5, 'lee@acme.test', 'Finance');
  importSnapshot(root, { version: 1, org: 'acme', importedAt: '2026-12-27T00:00:00Z', logins: {}, owners: [1], teams: [{ slug: 'web', members: [3], repos: [{ repo: 'acme/shop', permission: 'write' }] }], repos: [] } as never);
  const drive = new StandInDrive(undefined, []), top = drive.root('OneCrew OS');
  writeConfig(root, { ...readConfig(root), root: top.id });
  const input = () => ({ api: drive, config: readConfig(root), layout: companyLayout(root, readConfig(root), clock.t), people: employees(root), now: clock.t }), first = input();
  const done = await applyDrive(first, (await planDrive(first)).hash, (c) => writeConfig(root, c));
  assert.deepEqual(done.failed, []);
  const hub = gitHub(o), desk = accessDesk({ root, home, now: () => clock.t, gh: hub.call, drive: () => ({ api: drive }), tell: (who, title) => told.push(`${who}: ${title}`) });
  const p = (id: string): Resolved => resolve(root, id)!;
  /** Who a folder of the structure is shared with by address, as the Drive has it. */
  const on = async (key: string): Promise<string[]> => (await drive.permissions(readConfig(root).folders[key]!)).flatMap((x) => (x.emailAddress ? [`${x.emailAddress} ${x.role}`] : [])).sort();
  const terminal = async (who: string, ...a: string[]): Promise<string> => {
    const out: string[] = [];
    await documentsCommand(['access', ...a, '--as', who], root, (t) => out.push(t), { onServer: true, view: { address: () => undefined, take: async () => { throw new Error('no server'); } }, api: { call: () => ({ id: p(who).employee.githubId, login: who }) } as never, more: { home, gh: hub.call, drive: () => drive, now: () => clock.t } });
    return out.join('\n');
  };
  return { root, home, clock, told, drive, desk, hub, p, on, terminal };
}

test('someone with a personal address gets a Drive folder of their own accord, until the last day, and nobody else loses anything', async () => {
  const c = await company(), key = 'departments/finance';
  assert.deepEqual((await c.on(key)).filter((x) => x.startsWith('dev@')), []);
  const before = await c.on(key);
  await assert.rejects(c.desk.driveGive(c.p('dev'), { on: key, to: 'person:dev', level: 'view' }), /only a company owner/);
  const r = await c.desk.driveGive(c.p('boss'), { on: key, to: 'person:dev', level: 'view', until: '2026-12-30' });
  assert.match(r.said, /dev may view Finance until 2026-12-30/);
  assert.deepEqual(await c.on(key), [...before, 'dev@gmail.com reader'].sort());
  c.clock.t = T0 + 3 * DAY;
  assert.deepEqual(await c.desk.expire(), [], 'the last day still counts');
  c.clock.t = T0 + 4 * DAY;
  assert.match((await c.desk.expire()).join(), /dev no longer has Finance/);
  assert.deepEqual(await c.on(key), before);
  assert.deepEqual(readConfig(c.root).grants, []);
});

test('a private folder is never opened to everyone, and a file outside the company folders is refused', async () => {
  const c = await company(), secret = companyLayout(c.root, readConfig(c.root), T0).find((e) => e.sensitivity === 'restricted' && !e.closed)!;
  await assert.rejects(c.desk.driveGive(c.p('boss'), { on: secret.key, to: 'everyone', level: 'view' }), /is private/);
  const other = await c.drive.create(c.drive.root('Somewhere else').id, 'Private notes of another company', FOLDER);
  await assert.rejects(c.desk.driveGive(c.p('boss'), { on: `https://drive.google.com/drive/folders/${other.id}`, to: 'person:dev', level: 'view' }), /not in the company's folders|choose a folder/);
  assert.deepEqual(await c.drive.permissions(other.id), []);
});

test('a Google account someone names counts only after an owner says yes', async () => {
  const c = await company(), key = 'departments/engineering', kims = async () => (await c.on(key)).filter((x) => x.startsWith('kim'));
  assert.deepEqual(await kims(), [], 'GitHub hides their address, so nothing is shared');
  await assert.rejects(c.desk.address(c.p('dev'), 'kim', 'mallory@gmail.com'), /only say which Google account is yours/);
  await c.desk.address(c.p('kim'), 'kim', 'kim.home@gmail.com');
  assert.deepEqual(await kims(), [], 'their word alone shares nothing');
  assert.match(c.told.join(), /boss: kim opens the Drive with/);
  const s = c.desk.advice('kim').find((a) => a.todo?.do === 'address')!;
  await assert.rejects(c.desk.accept(c.p('kim'), [s.id]), /only a company owner/);
  await c.desk.accept(c.p('boss'), [s.id]);
  assert.equal((await kims()).length, 1);
  assert.equal(c.desk.advice('kim').some((a) => a.id === s.id), false, 'a suggestion that was done is gone');
});

test('people ask, only an owner answers, and yes means that the access is there', async () => {
  const c = await company();
  c.desk.ask(c.p('lee'), { kind: 'repo', on: 'site', level: 'read', why: 'to check the prices', until: '2027-01-10' });
  assert.throws(() => c.desk.ask(c.p('lee'), { kind: 'repo', on: 'acme/site', level: 'read', why: 'again' }), /asked for that already/);
  assert.throws(() => c.desk.ask(c.p('lee'), { kind: 'repo', on: 'other/site', level: 'read', why: 'x' }), /one of your organization's/);
  assert.throws(() => c.desk.ask(c.p('lee'), { kind: 'repo', on: 'site', level: 'admin', why: 'x' }), /ask for read or write/);
  const id = c.desk.view().requests[0]!.id;
  await assert.rejects(c.desk.answer(c.p('lee'), id, true), /only a company owner/);
  await c.desk.answer(c.p('boss'), id, true);
  assert.equal(c.hub.people['acme/site']!.lee, 'pull');
  assert.match(c.told.join(), /lee: You may read acme\/site/);
  c.clock.t = Date.parse('2027-01-11T01:00:00Z');
  await c.desk.expire();
  assert.equal(c.hub.people['acme/site']!.lee, undefined, 'it ended by itself');
  c.desk.ask(c.p('lee'), { kind: 'repo', on: 'site', level: 'write', why: 'to change them' });
  await c.desk.answer(c.p('boss'), c.desk.view().requests[0]!.id, false, { said: 'ask dev' });
  assert.equal(c.hub.people['acme/site']!.lee, undefined);
  assert.equal(c.desk.mine(c.p('lee')).requests[0]!.said, 'ask dev');
});

test('what should not be open on GitHub is found, closed with one yes, and what changed meanwhile is left alone', async () => {
  const c = await company();
  await c.desk.refresh();
  const all = c.desk.advice(), stranger = all.find((a) => /stranger/.test(a.text))!, dev = all.find((a) => /^dev can delete acme\/shop/.test(a.text))!;
  assert.equal(stranger.kind, 'close');
  assert.ok(dev, JSON.stringify(all.map((a) => a.text)));
  await c.desk.accept(c.p('boss'), [stranger.id]);
  assert.equal(c.hub.people['acme/shop']!.stranger, undefined);
  assert.equal(c.hub.people['acme/shop']!.dev, 'admin', 'only what was chosen');
  assert.match((await c.desk.accept(c.p('boss'), [stranger.id])).lines!.join(), /no longer holds/);
  c.desk.hide(c.p('boss'), dev.id);
  assert.equal(c.desk.advice().some((a) => a.id === dev.id), false);
});

test('an app that may not read teams still shows the repositories, and says what to allow', async () => {
  const c = await company({ noTeams: true }), r = await c.desk.refresh();
  assert.equal(r.partial, true);
  assert.deepEqual(r.repos.map((x) => x.repo), ['acme/shop', 'acme/site']);
  assert.deepEqual(r.repos[0]!.teams, [{ team: 'web', level: 'write' }], 'the teams as they were last brought up to date');
});

test('a department added later gets its Drive folder, shared with its people', async () => {
  const c = await company();
  const r = await c.desk.follow(() => { addDepartment(c.root, { name: 'Legal', people: ['lee'] }, 'boss'); return { said: 'Legal is added' }; });
  assert.ok(readConfig(c.root).folders['departments/legal'], (r as { lines?: string[] }).lines?.join('\n'));
  assert.ok((await c.on('departments/legal')).some((x) => x.startsWith('lee@acme.test')));
  assert.deepEqual((await c.on('departments/finance')).filter((x) => x.startsWith('lee@')), [], 'and they leave the folder of the department they were in');
});

test('the terminal does the same as the page, for the same people', async () => {
  const c = await company();
  assert.match(await c.terminal('lee', 'suggestions'), /for a company owner, an administrator or an auditor/);
  assert.match(await c.terminal('boss', 'github', 'read'), /2 repositories read/);
  const s = await c.terminal('boss', 'suggestions');
  const id = /^(\w+)  GitHub: stranger/m.exec(s)?.[1];
  assert.ok(id, s);
  assert.match(await c.terminal('boss', 'accept', id), /1 of 1 done/);
  assert.match(await c.terminal('boss', 'github'), /acme\/shop .*team web write, dev admin/);
  assert.match(await c.terminal('lee', 'ask', 'repo', 'site', 'read', '--why', 'prices'), /Asked/);
  const ask = /^(\w+)  lee asks to read acme\/site: prices/m.exec(await c.terminal('boss', 'requests'))?.[1];
  assert.match(await c.terminal('lee', 'answer', ask!, 'yes'), /only a company owner/);
  await c.terminal('boss', 'answer', ask!, 'yes');
  assert.equal(c.hub.people['acme/site']!.lee, 'pull');
  assert.match(await c.terminal('boss', 'drive', 'give', 'departments/finance', 'person:dev', 'view'), /dev may view Finance/);
  const grant = /^(\w+)  view .*Finance/m.exec(await c.terminal('boss', 'drive'))?.[1];
  assert.match(await c.terminal('boss', 'for', 'dev'), /Google Drive[\s\S]*view .*Finance/);
  await c.terminal('boss', 'drive', 'end', grant!);
  assert.deepEqual((await c.on('departments/finance')).filter((x) => x.startsWith('dev@')), []);
});
