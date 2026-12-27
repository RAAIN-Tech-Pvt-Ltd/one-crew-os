// What a company server does without anyone's computer: assistants on their times, GitHub's work and the company Drive.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee, importSnapshot, resolve, type Profile } from '../src/core/company/people.ts';
import { runCompanySetup } from '../src/core/company/setup.ts';
import { StandInDrive } from '../src/core/drive/standin.ts';
import { readConfig } from '../src/core/drive/layout.ts';
import { addAccount } from '../src/core/agentpane/connect.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { Assistants, runNow, SERVER_RUNNER } from '../src/core/host/assistants.ts';
import { connectDriveKey, driveState, folderId, forgetDriveKey } from '../src/core/host/drive-key.ts';
import { GitHubWork, type Gh } from '../src/core/host/github-work.ts';
import { roleCommand } from '../src/core/roles/cli.ts';
import { readSettings } from '../src/core/roles/pack.ts';
import { connectionRows } from '../src/core/roles/service.ts';
import { readSchedule } from '../src/core/schedule/file.ts';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'crew-anywhere-'));
const person = (root: string, id: string, n: number, authority: Profile): void => { addEmployee(root, { id, githubId: n, login: id, email: `${id}@acme.test`, department: 'eng', position: 'x', authority }); };

test('an assistant switched on at the server runs there when it is due, once, and one that needs an agent only when one is signed in', async () => {
  const root = tmp(), home = tmp(), ran: string[][] = [];
  const clock = { t: new Date('2026-12-21T07:00:00').getTime() };
  const a = new Assistants({ root, home, now: () => clock.t, run: async (args) => { ran.push(args); return { ok: true, out: 'done' }; } });
  assert.match(a.turn('ceo', true), /CEO assistant is on and runs on this server/);
  assert.equal(readSettings(root).placement!.ceo, SERVER_RUNNER);
  assert.equal(readSchedule(root).jobs.find((j) => j.id === 'role-ceo')!.runner, SERVER_RUNNER, 'a computer serving the schedule leaves it to the server');
  assert.throws(() => a.turn('developer', true), /none is signed in on this server/);
  assert.throws(() => a.turn('cto', true), /not connected/);
  for (const c of ['ci', 'pull-requests', 'releases', 'github-issue']) a.connect(c, true);
  a.turn('cto', true);

  assert.deepEqual(await a.tick(), ['cto', 'events'].slice(1), 'nothing is due the moment it is switched on, except looking for events');
  clock.t = new Date('2026-12-21T09:01:00').getTime();
  assert.deepEqual(await a.tick(), ['cto', 'events'], 'weekdays at 09:00');
  clock.t += 60_000;
  assert.deepEqual(await a.tick(), [], 'once');
  assert.deepEqual(ran.at(-1), ['role', 'watch', '--runner', SERVER_RUNNER]);
  a.turn('cto', false);
  clock.t = new Date('2026-12-25T16:05:00').getTime();
  assert.deepEqual(await a.tick(), ['ceo', 'events'], 'fridays at 16:00, and what is off does not run');

  addAccount('claude', 'chat', new AgentOpsStore(join(home, 'agentops')));
  assert.throws(() => a.ready('developer', {}), /choose at least one repository/);
  assert.match(a.ready('developer', { repositories: ['acme/shop'] }), /Connected issues\. Reads acme\/shop\..*runs on this server/);
  assert.match(await a.runNow('developer'), /done/);
  assert.deepEqual(ran.at(-1), ['role', 'run', 'developer', '--trigger', 'manual', '--evidence-only'], 'it gets only what was fetched for it');
  assert.match(await runNow({ root, home }, 'developer', () => new Promise(() => {}), { patienceMs: 5 }), /is at work/, 'a page does not wait minutes for an agent');
});

test('what no assistant can use yet is said to be unbuilt, not connected', () => {
  const w = { root: tmp(), home: tmp() }, a = new Assistants(w);
  assert.match(a.connect('drive', true), /not built in this version/);
  assert.match(a.connect('ci', true), /ci is connected/);
  const built = Object.fromEntries(connectionRows(w).map((c) => [c.name, c.built]));
  assert.deepEqual([built.ci, built['github-issue'], built.drive, built.message, built['dependency-alerts']], [true, true, false, true, false]);
});

test('an assistant that fails is said in the log, and waits for its next time', async () => {
  const root = tmp(), home = tmp(), log: string[] = [];
  const clock = { t: new Date('2026-12-21T07:00:00').getTime() };
  const a = new Assistants({ root, home, now: () => clock.t, log: (t) => log.push(t), run: async () => ({ ok: false, out: 'GitHub refused' }) });
  a.turn('chief-of-staff', true);
  clock.t = new Date('2026-12-21T08:01:00').getTime();
  assert.ok((await a.tick()).includes('chief-of-staff'));
  assert.match(log[0]!, /chief-of-staff did not finish: GitHub refused/);
  assert.deepEqual(await a.tick(), []);
  await assert.rejects(a.runNow('chief-of-staff'), /GitHub refused/);
});

test('a computer that watches for events leaves the server\'s assistants to the server', async () => {
  const root = tmp(), home = tmp(), api: { asked: string[]; call: (m: string, p: string) => unknown } = { asked: [], call: (_m, p) => { api.asked.push(p); return { workflow_runs: [] }; } };
  const a = new Assistants({ root, home });
  for (const c of ['ci', 'pull-requests', 'releases', 'github-issue']) a.connect(c, true);
  assert.equal(await roleCommand(['repositories', 'acme/shop'], root, () => {}, { home }), 0);
  assert.equal(await roleCommand(['repositories', 'nonsense'], root, () => {}, { home }), 1);
  a.turn('cto', true);
  await roleCommand(['watch'], root, () => {}, { home, api });
  assert.equal(api.asked.length, 0);
  await roleCommand(['watch', '--runner', SERVER_RUNNER], root, () => {}, { home, api });
  assert.ok(api.asked.some((p) => p.startsWith('repos/acme/shop/')));
});

test('the releases of every repository come together, drafts only to who may see them, and one that fails hides no other', async () => {
  const root = tmp();
  person(root, 'dev', 2, 'employee');
  importSnapshot(root, { version: 1, org: 'acme', importedAt: 'x', teams: [{ slug: 'eng', members: [2], repos: [{ repo: 'acme/shop', permission: 'write' }, { repo: 'acme/docs', permission: 'read' }, { repo: 'acme/gone', permission: 'read' }] }] });
  const nodes = [{ tagName: 'v2', isDraft: true, createdAt: 'b' }, { tagName: 'v1', name: 'One', isDraft: false, publishedAt: 'a' }];
  const gh: Gh = async (_m, path, body) => {
    if (path !== 'graphql') throw new Error(`HTTP 403 ${path}`);
    const q = (body as { query: string }).query, data: Record<string, unknown> = {};
    for (const m of q.matchAll(/(r\d+):repository\(owner:"acme",name:"(\w+)"\)/g)) { if (m[2] === 'gone') throw new Error('Could not resolve to a Repository'); data[m[1]!] = { url: `https://github.com/acme/${m[2]}`, isArchived: false, releases: { totalCount: 2, nodes } }; }
    return { data };
  };
  const g = new GitHubWork({ root, gh }), r = (await g.released(resolve(root, 'dev')!)) as { repos: { repo: string; problem?: string; releases: { tag: string }[] }[] };
  const of = (n: string) => r.repos.find((x) => x.repo === `acme/${n}`)!;
  assert.deepEqual([of('shop').releases.map((x) => x.tag), of('docs').releases.map((x) => x.tag)], [['v2', 'v1'], ['v1']]);
  assert.match(of('gone').problem!, /Could not resolve/);
  const places = await g.deployments(resolve(root, 'dev')!, 'acme/shop') as { problem?: string; environments: unknown[] };
  assert.deepEqual(places.environments, []);
  assert.match(places.problem!, /does not let this server read the environments and deployments of acme\/shop/);
});

test('on GitHub each person reaches their own repositories, changes only those they may write to, and is named', async () => {
  const root = tmp();
  person(root, 'boss', 1, 'company_owner'); person(root, 'dev', 2, 'employee'); person(root, 'aud', 3, 'auditor');
  importSnapshot(root, { version: 1, org: 'acme', importedAt: 'x', teams: [
    { slug: 'eng', members: [2, 3], repos: [{ repo: 'acme/shop', permission: 'write' }, { repo: 'acme/docs', permission: 'read' }] },
    { slug: 'ops', members: [], repos: [{ repo: 'acme/secret', permission: 'admin' }] },
  ] });
  const sent: { path: string; body?: any }[] = [];
  const gh: Gh = async (method, path, body) => {
    if (method === 'POST') { sent.push({ path, body }); return { number: 7 }; }
    if (path.endsWith('/environments')) return { environments: [{ name: 'production', protection_rules: [{ type: 'required_reviewers' }] }, { name: 'staging' }] };
    if (path.includes('/statuses')) return [{ state: 'success', environment_url: 'javascript:alert(1)' }];
    if (path.includes('/deployments')) return [{ id: 2, environment: 'production', ref: 'v1.0.0', created_at: 'b' }, { id: 1, environment: 'production', ref: 'v0.9.0', created_at: 'a' }];
    if (path.includes('/dependabot/')) return [{ security_advisory: { severity: 'high', summary: 'A hole' }, dependency: { package: { name: 'left' } } }];
    if (path.includes('/releases')) return [{ id: 1, tag_name: 'v1.0.0', html_url: 'javascript:alert(1)', body: 'notes' }, { id: 2, tag_name: 'v2.0.0', draft: true, body: 'secret plans' }];
    if (path.includes('/pulls')) return [{ number: 3, title: 'Fix', user: { login: 'dev' }, head: { ref: 'fix' }, base: { ref: 'main' }, html_url: 'https://github.com/acme/shop/pull/3' }];
    if (path.includes('/issues')) return [{ number: 4, title: 'Bug', labels: [{ name: 'bug' }] }, { number: 3, title: 'Fix', pull_request: {} }];
    if (path.includes('/runs')) return { workflow_runs: [{ id: 9, status: 'completed', conclusion: 'failure' }] };
    if (path.includes('/workflows')) return { workflows: [{ id: 5, name: 'Release', state: 'active' }, { id: 6, name: 'Old', state: 'disabled_manually' }] };
    return { default_branch: 'main' };
  };
  const g = new GitHubWork({ root, gh }), who = (id: string) => resolve(root, id)!;
  assert.deepEqual(g.repos(who('dev')), [{ repo: 'acme/docs', write: false }, { repo: 'acme/shop', write: true }]);
  assert.deepEqual(g.repos(who('aud')).map((r) => r.write), [false, false], 'an auditor changes nothing');
  assert.equal(g.repos(who('boss')).length, 3);
  await assert.rejects(g.work(who('dev'), 'acme/secret'), /not one your teams have/);
  await assert.rejects(g.work(who('dev'), 'acme/shop/../secret'), /not one your teams have/);
  const w = await g.work(who('dev'), 'acme/shop') as { pulls: { number: number }[]; issues: { number: number }[] };
  assert.deepEqual([w.pulls.map((x) => x.number), w.issues.map((x) => x.number)], [[3], [4]], 'a pull request is not listed twice');
  assert.deepEqual((await g.checks(who('dev'), 'acme/shop') as { workflows: { id: number }[] }).workflows.map((x) => x.id), [5]);
  assert.equal((await g.releases(who('dev'), 'acme/shop') as { releases: { url: string }[] }).releases[0]!.url, 'https://github.com', 'only an address on GitHub is linked');

  // GitHub shows alerts and unpublished releases only to those who may change the repository, and so does this.
  const tags = async (id: string, repo: string): Promise<string[]> => (await g.releases(who(id), repo) as { releases: { tag: string }[] }).releases.map((r) => r.tag);
  assert.deepEqual([await tags('dev', 'acme/shop'), await tags('dev', 'acme/docs'), await tags('boss', 'acme/docs')], [['v1.0.0', 'v2.0.0'], ['v1.0.0'], ['v1.0.0', 'v2.0.0']]);
  const alerts = async (id: string, repo: string) => (await g.quality(who(id), repo) as { alerts?: unknown[]; noAlerts?: string });
  assert.equal((await alerts('dev', 'acme/shop')).alerts!.length, 1);
  assert.match((await alerts('dev', 'acme/docs')).noAlerts!, /may change this repository/);

  assert.deepEqual(await g.deployments(who('dev'), 'acme/shop'), { environments: [{ name: 'production', approval: true, last: { ref: 'v1.0.0', state: 'success', at: 'b', by: '' } }, { name: 'staging', approval: false }] }, 'the newest of each, and no address that is not one');
  await assert.rejects(g.deployments(who('dev'), 'acme/secret'), /not one your teams have/);

  await assert.rejects(g.release(who('dev'), { repo: 'acme/docs', tag: 'v2.0.0', branch: 'main' }), /read acme\/docs and not change it/);
  await assert.rejects(g.release(who('aud'), { repo: 'acme/shop', tag: 'v2.0.0', branch: 'main' }), /not change it/);
  await assert.rejects(g.release(who('dev'), { repo: 'acme/shop', tag: 'v1.0.0', branch: 'main' }), /already has a release/);
  await assert.rejects(g.release(who('dev'), { repo: 'acme/shop', tag: '--x', branch: 'main' }), /version such as/);
  await assert.rejects(g.start(who('dev'), { repo: 'acme/shop', workflow: '../9', branch: 'main' }), /choose one/);
  assert.equal(sent.length, 0, 'nothing refused reached GitHub');
  await g.release(who('dev'), { repo: 'acme/shop', tag: 'v1.1.0', branch: 'main', prerelease: true });
  assert.deepEqual([sent[0]!.path, sent[0]!.body.prerelease], ['repos/acme/shop/releases', true]);
  assert.match(sent[0]!.body.body, /@dev/);
  await g.start(who('dev'), { repo: 'acme/shop', workflow: '5', branch: 'main' });
  await g.again(who('dev'), { repo: 'acme/shop', run: 9 });
  assert.match(await g.openIssue(who('dev'), { repo: 'acme/shop', title: 'New' }), /#7/);
  assert.deepEqual(sent.slice(1).map((s) => s.path), ['repos/acme/shop/actions/workflows/5/dispatches', 'repos/acme/shop/actions/runs/9/rerun-failed-jobs', 'repos/acme/shop/issues']);
});

test('the company server shows how each pull request was tested, starts a test and opens the pull request that turns it on', async () => {
  const root = tmp();
  person(root, 'dev', 2, 'employee');
  person(root, 'reader', 3, 'employee');
  importSnapshot(root, { version: 1, org: 'acme', importedAt: 'x', teams: [
    { slug: 'eng', members: [2], repos: [{ repo: 'acme/shop', permission: 'write' }] }, { slug: 'read', members: [3], repos: [{ repo: 'acme/shop', permission: 'read' }] },
  ] });
  const sent: { path: string; body?: any }[] = [];
  let settings: object | undefined;
  const gh: Gh = async (method, path, body) => {
    if (path === 'graphql') return { data: { repository: { pullRequests: { nodes: [{ number: 12, title: 'Coupon', url: 'https://github.com/acme/shop/pull/12', author: { login: 'dev' }, commits: { nodes: [{ commit: { status: { contexts: [{ context: 'ci', state: 'SUCCESS' }, { context: 'onecrew/qa', state: 'FAILURE', description: '1 failed', targetUrl: 'javascript:alert(1)' }] } } }] } }, { number: 13, title: 'New', commits: { nodes: [{ commit: { status: null } }] } }] } } } };
    if (method === 'POST') { sent.push({ path, body }); return { number: 40, sha: 'c'.repeat(40) }; }
    if (path.includes('/contents/')) { if (!settings) throw new Error('GitHub refused GET: HTTP 404: Not Found'); return { content: Buffer.from(JSON.stringify(settings)).toString('base64') }; }
    if (path.includes('/git/ref/')) return { object: { sha: 'b'.repeat(40) } };
    if (path.includes('/workflows')) return { workflows: [{ id: 5, path: '.github/workflows/onecrew-qa.yml', state: 'active' }] };
    if (path.includes('/comments')) return [{ body: '<!-- onecrew-qa pull=12 sha=abc outcome=failed -->\n<!-- onecrew-found [{"type":"bug","title":"The total is wrong","body":"Seen"}] -->', author_association: 'MEMBER' }, { body: '<!-- onecrew-qa pull=12 sha=abc outcome=failed -->\n<!-- onecrew-found [{"type":"bug","title":"By a stranger","body":"x"}] -->', author_association: 'NONE' }];
    if (path.endsWith('/issue-types')) throw new Error('404');
    if (path.includes('/labels')) return [{ name: 'type: bug' }];
    return { default_branch: 'main' };
  };
  const g = new GitHubWork({ root, gh }), who = (id: string) => resolve(root, id)!;
  const q = await g.qa(who('reader'), 'acme/shop') as { on: boolean; pulls: { number: number; state?: string; said?: string; run?: string }[] };
  assert.deepEqual([q.on, q.pulls.map((p) => [p.number, p.state, p.said, p.run])], [true, [[12, 'failure', '1 failed', 'https://github.com'], [13, undefined, undefined, undefined]]]);
  const { found } = await g.noted(who('reader'), 'acme/shop', '12') as { found: { type: string; title: string; body: string }[] };
  assert.deepEqual(found, [{ type: 'bug', title: 'The total is wrong', body: 'Seen' }]);
  for (const act of [g.testPull(who('reader'), { repo: 'acme/shop', pull: 12 }), g.setUpQa(who('reader'), { repo: 'acme/shop' })]) await assert.rejects(act, /not change it/);
  await assert.rejects(g.setUpQa(who('dev'), { repo: 'acme/shop' }), /Say how the app is started/);
  assert.equal(sent.length, 0);

  await g.openIssue(who('dev'), { repo: 'acme/shop', ...found[0] });
  assert.deepEqual([sent[0]!.body.type, sent[0]!.body.labels], [undefined, ['type: bug']], 'a personal account has no types, so its label is used');
  await g.testPull(who('dev'), { repo: 'acme/shop', pull: 12 });
  assert.deepEqual(sent[1], { path: 'repos/acme/shop/actions/workflows/onecrew-qa.yml/dispatches', body: { ref: 'main', inputs: { pull: '12' } } });
  assert.match(await g.setUpQa(who('dev'), { repo: 'acme/shop', start: 'npm run dev', url: 'http://localhost:3000' }), /#40 turns it on when it is merged.*ANTHROPIC_API_KEY/);
  assert.deepEqual(sent.slice(2).map((s) => s.path.replace('repos/acme/shop/', '')), ['git/trees', 'git/commits', 'git/refs', 'pulls'], 'the main branch is never written');
  assert.deepEqual(sent[2]!.body.tree.map((f: { path: string }) => f.path), ['.onecrew/qa.json', '.github/workflows/onecrew-qa.yml']);
  settings = { version: 1, projects: { web: { url: 'http://localhost:3000', accounts: { user: { password: 'SHOP_PASSWORD' } } } } };
  assert.match(await g.setUpQa(who('dev'), { repo: 'acme/shop' }), /SHOP_PASSWORD, ANTHROPIC_API_KEY/);
  assert.deepEqual(sent[6]!.body.tree.map((f: { path: string }) => f.path), ['.github/workflows/onecrew-qa.yml'], 'settings that are there stay');
});

test('the Drive key is kept only once Google took it, outside the company repository', async () => {
  const root = tmp(), home = tmp();
  person(root, 'boss', 1, 'company_owner');
  const drive = new StandInDrive(join(tmp(), 'drive.json'), []), top = drive.root().id;
  const key = JSON.stringify({ client_email: 'crew@acme.test', private_key: 'not-a-real-key', token_uri: 'https://evil.test' });
  assert.equal(folderId('https://drive.google.com/drive/folders/abcdefghijk?usp=sharing'), 'abcdefghijk');
  await assert.rejects(connectDriveKey(root, home, '{}', 'abcdefghijk'), /not a service account key/);
  const kept = join(home, 'host', 'drive-key.json');
  await assert.rejects(connectDriveKey(root, home, key, 'a-folder-not-shared', () => drive), /not shared with crew@acme.test/);
  assert.equal(existsSync(kept), false);
  const before = process.env.ONECREW_DRIVE_KEY;
  try {
    let seen: object = {};
    const id = /^[\w-]{10,100}$/.test(top) ? top : (await drive.create(top, 'Company', 'application/vnd.google-apps.folder')).id;
    assert.match(await connectDriveKey(root, home, key, id, (k) => { seen = k; return drive; }), /is connected.*everyone the top folder is shared with can open them all/);
    assert.deepEqual(Object.keys(seen), ['client_email', 'private_key'], 'an address inside the key is not used');
    assert.equal(process.env.ONECREW_DRIVE_KEY, kept);
    assert.equal(driveState(root, home).account, 'crew@acme.test');
    assert.equal(driveState(root, home).folders, driveState(root, home).of);
    assert.doesNotMatch(JSON.stringify(readConfig(root)), /not-a-real-key/);
    forgetDriveKey(home);
    assert.equal(process.env.ONECREW_DRIVE_KEY, undefined);
  } finally { if (before === undefined) delete process.env.ONECREW_DRIVE_KEY; else process.env.ONECREW_DRIVE_KEY = before; }
});

test('setup on a server reads the repositories its teams came without, and sends nobody to a computer for the Drive', async () => {
  const root = tmp(), said: string[] = [], asked: string[] = [];
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  person(root, 'boss', 1, 'company_owner');
  importSnapshot(root, { version: 1, org: 'acme', importedAt: '2026-12-24T00:00:00Z', teams: [] });
  const r = await runCompanySetup({
    hosted: true, say: (t) => said.push(t), ask: async (_q, k) => { asked.push(k); return k === 'company:products' ? 'skip' : ''; }, drive: () => undefined,
    api: { call: () => ({ id: 1, login: 'boss' }) }, repos: { list: () => [{ id: 11, fullName: 'acme/handbook', private: true }] },
  }, { root, yes: false });
  assert.ok(asked.includes('company:repos'));
  assert.match(readFileSync(join(root, '.onecrew', 'company', 'repositories.json'), 'utf8'), /acme\/handbook/);
  assert.equal(r[1]!.state, 'set');
  assert.ok(asked.includes('company:knowledge'), 'so the knowledge repositories can be chosen');
  assert.match(r[5]!.note, /a button on the Connections page/);
  assert.doesNotMatch(said.join('\n'), /ONECREW_DRIVE_KEY|onecrew me --as me/);
});

test('a broken settings file starts no assistant and is said', async () => {
  const root = tmp(), home = tmp(), log: string[] = [];
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'roles.json'), '{');
  assert.deepEqual(await new Assistants({ root, home, log: (t) => log.push(t), run: async () => ({ ok: true, out: '' }) }).tick(), []);
  assert.match(log[0]!, /could not be started/);
});

test('the company server shows where an app runs, and tests, deploys or changes it only for those who may', async () => {
  const root = tmp();
  person(root, 'dev', 2, 'employee');
  person(root, 'reader', 3, 'employee');
  importSnapshot(root, { version: 1, org: 'acme', importedAt: 'x', teams: [
    { slug: 'eng', members: [2], repos: [{ repo: 'acme/shop', permission: 'write' }] }, { slug: 'read', members: [3], repos: [{ repo: 'acme/shop', permission: 'read' }] },
  ] });
  const files: Record<string, string> = {}, sent: { path: string; body?: any }[] = [];
  const gh: Gh = async (method, path, body) => {
    if (method === 'POST') { sent.push({ path, body }); return { number: 41, sha: 'c'.repeat(40) }; }
    const at = /\/contents\/([^?]+)/.exec(path)?.[1];
    if (at) { const t = files[decodeURIComponent(at)]; if (t === undefined) throw new Error('GitHub refused GET: HTTP 404: Not Found'); return { content: Buffer.from(t).toString('base64') }; }
    if (path.includes('/git/ref/')) return { object: { sha: 'b'.repeat(40) } };
    if (path.includes('/commits/')) return { sha: 'd'.repeat(40) };
    return { default_branch: 'main' };
  };
  let now = 0;
  const g = new GitHubWork({ root, gh, now: () => now }), who = (id: string) => resolve(root, id)!;
  await assert.rejects(g.setPlace(who('reader'), { repo: 'acme/shop', name: 'staging', url: 'https://staging.acme.test' }), /not change it/);
  assert.match(await g.setPlace(who('dev'), { repo: 'acme/shop', name: 'staging', url: 'https://staging.acme.test', deploy: 'npm run deploy:staging', tests: 'tag:smoke', approval: true }), /#41 sets up staging/);
  for (const f of sent.find((s) => s.path.endsWith('/git/trees'))!.body.tree as { path: string; content: string }[]) files[f.path] = f.content;
  assert.match(files['.github/workflows/onecrew-qa.yml']!, /qa env /, 'the tests on an environment come with it');
  now += 10 * 60_000; sent.length = 0;
  const p = await g.places(who('reader'), 'acme/shop') as { testing: boolean; deploying: boolean; environments: { name: string; tests: string; approval: boolean; deploys: boolean }[] };
  const staging = p.environments.find((e) => e.name === 'staging')!;
  assert.deepEqual([p.testing, p.deploying, staging.tests, staging.approval, staging.deploys], [true, true, 'tag:smoke', true, true]);
  await assert.rejects(g.testPlace(who('reader'), { repo: 'acme/shop', environment: 'staging' }), /not change it/);
  await assert.rejects(g.testPlace(who('dev'), { repo: 'acme/shop', environment: 'staging', cases: '--post' }), /name cases/);
  await assert.rejects(g.deploy(who('dev'), { repo: 'acme/shop', environment: 'staging', branch: 'main' }), /say why/);
  await assert.rejects(g.deploy(who('dev'), { repo: 'acme/shop', environment: 'nowhere', branch: 'main', reason: 'x' }), /no deploy/);
  assert.equal(sent.length, 0, 'nothing refused reached GitHub');
  await g.testPlace(who('dev'), { repo: 'acme/shop', environment: 'staging', cases: 'tag:smoke sign-in' });
  assert.deepEqual(sent[0]!.body.inputs, { environment: 'staging', cases: 'tag:smoke sign-in' });
  await g.deploy(who('dev'), { repo: 'acme/shop', environment: 'staging', branch: 'main', reason: 'All cases pass', test: true });
  assert.deepEqual([sent[1]!.body.inputs.commit, sent[1]!.body.inputs.test], ['d'.repeat(40), 'true']);
  assert.match(sent[2]!.body.body, /Go for staging, from @dev.*All cases pass/);
});
