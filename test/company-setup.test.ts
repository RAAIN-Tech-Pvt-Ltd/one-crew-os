// Company OS setup: each part offers only what is missing, writes through the same functions as its command, keeps what
// is done when the person stops, and is found in setup and in help.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runCompanySetup, type CompanySetupIO, PARTS } from '../src/core/company/setup.ts';
import { runSetup } from '../src/core/setup.ts';
import { employees, snapshot } from '../src/core/company/people.ts';
import { inventory, links, type RepoInfo, type RepoSource } from '../src/core/company/repos.ts';
import { tree } from '../src/core/company/scopes.ts';
import { structureOf } from '../src/core/drive/grants.ts';
import { readConfig } from '../src/core/drive/layout.ts';
import { readPlan } from '../src/core/storage/plan.ts';
import { signInSetting } from '../src/core/company/signin-rule.ts';
import { StandInDrive } from '../src/core/drive/standin.ts';
import type { DriveApi } from '../src/core/drive/api.ts';
import type { GitHubApi } from '../src/core/roles/github.ts';
import { COMPANY_HELP, companyCommand } from '../src/core/company/cli.ts';
import { HELP } from '../src/ui/commands.ts';
import { everydayHelp } from '../src/ui/everyday.ts';

/** GitHub as dana sees it: one organization with one team that reaches both repositories. */
const github = (login = 'dana', id = 1001): GitHubApi & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    call(method, path) {
      calls.push(`${method} ${path}`);
      if (method !== 'GET') throw new Error(`GitHub is only read in setup, not ${method} ${path}`);
      const p = path.replace(/[?&]per_page=100&page=\d+$/, '');
      if (p === 'user') return { id, login };
      if (/page=([2-9]|10)$/.test(path)) return [];
      if (p === 'orgs/acme/teams') return [{ slug: 'eng' }];
      if (p === 'orgs/acme/teams/eng/members') return [{ id, login }];
      if (p === 'orgs/acme/teams/eng/repos') return [{ full_name: 'acme/app', role_name: 'admin' }, { full_name: 'acme/handbook', role_name: 'admin' }];
      throw new Error(`unexpected ${path}`);
    },
  };
};
const R = (id: number, fullName: string, extra: Partial<RepoInfo> = {}): RepoInfo => ({ id, fullName, private: true, ...extra });
const repos: RepoSource = {
  list: () => [R(11, 'acme/app', { readme: 'npm install && npm run build; src/ holds the app' }), R(12, 'acme/handbook', { description: 'Company handbook and policies' })],
  teams: () => [{ slug: 'eng', repos: ['acme/app', 'acme/handbook'] }],
};
/** A Drive that answers as Google would: the stand-in, connected. */
const google = (): { drive: DriveApi; top: string } => {
  const d = new StandInDrive();
  const top = d.root().id;
  Object.defineProperty(d, 'kind', { value: 'google' });
  return { drive: d as unknown as DriveApi, top };
};

const workspace = (): string => {
  // In a folder of its own: setup looks at, and may create, folders beside the repository.
  const root = join(mkdtempSync(join(tmpdir(), 'onecrew-company-setup-')), 'app');
  mkdirSync(root);
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main']);
  execFileSync('git', ['-C', root, 'remote', 'add', 'origin', 'https://github.com/acme/app.git']);
  return root;
};

async function run(root: string, answers: Record<string, string>, extra: Partial<CompanySetupIO> = {}, yes = false) {
  const said: string[] = [];
  const asked: string[] = [];
  const results = await runCompanySetup({ say: (t) => said.push(t), ask: async (_q, key) => { asked.push(key); return answers[key] ?? ''; }, api: github(), repos, ...extra }, { root, yes });
  return { said: said.join('\n'), asked, results };
}

test('a first run sets up every part in order, through the same records the company commands keep', async () => {
  const root = workspace();
  const { drive, top } = google();
  const { said, results } = await run(root, { 'company:owner-email': 'dana@acme.test', 'company:drive-root': top, 'company:drive-confirm': 'y', 'company:storage-plan': '3' }, { drive: () => drive });
  assert.deepEqual(results.map((r) => r.part), [...PARTS]);
  PARTS.forEach((p, i) => assert.match(said, new RegExp(`Company OS ${i + 1} of ${PARTS.length}: ${p}`)));
  const [dana] = employees(root);
  assert.equal(dana?.id, 'dana');
  assert.equal(dana?.authority, 'company_owner');
  assert.equal(dana?.githubId, 1001, 'the owner is matched by the GitHub id the sign-in gives, not a typed one');
  assert.equal(snapshot(root)?.org, 'acme', 'the organization suggested from the origin remote is read');
  assert.deepEqual(inventory(root).map((r) => r.fullName), ['acme/app', 'acme/handbook']);
  assert.deepEqual(links(root).map((l) => [l.repoId, l.unit, l.role, l.confirmedBy]), [[12, 'department:leadership', 'documentation', 'dana']], 'only the repository that reads as documents is offered as company knowledge');
  assert.ok(tree(root).departments.some((d) => d.id === 'leadership'), 'a department for the people in it');
  const config = readConfig(root);
  assert.equal(Object.keys(config.folders).length, structureOf(root, config).length, 'every Drive folder of the layout is made');
  assert.equal(readPlan(root)?.mode, 'team');
  assert.equal(signInSetting(root).required, false, 'the sign-in rule is only turned on by a yes');
  assert.deepEqual(results.map((r) => r.state), ['set', 'set', 'set', 'set', 'skipped', 'set', 'set']);
});

test('running it again shows what is done and asks nothing twice', async () => {
  const root = workspace();
  const { drive, top } = google();
  await run(root, { 'company:owner-email': 'dana@acme.test', 'company:drive-root': top, 'company:drive-confirm': 'y', 'company:storage-plan': '2' }, { drive: () => drive });
  const again = await run(root, {}, { drive: () => drive });
  assert.deepEqual(again.asked.filter((k) => !['company:org', 'company:signin'].includes(k)), [], `asked again: ${again.asked.join(', ')}`);
  assert.deepEqual(again.results.map((r) => r.state), ['done', 'done', 'done', 'done', 'skipped', 'done', 'done']);
  assert.equal(employees(root).length, 1);
  assert.equal(links(root).length, 1);
});

test('--yes only reports: nothing is written and GitHub is asked only who is signed in', async () => {
  const root = workspace();
  const api = github();
  const said: string[] = [];
  const results = await runCompanySetup({ say: (t) => said.push(t), ask: async () => { throw new Error('--yes asks nothing'); }, api, repos }, { root, yes: true });
  assert.equal(results.length, PARTS.length);
  assert.deepEqual(api.calls, ['GET user']);
  for (const f of ['company/employees.json', 'company/github-org.json', 'company/repos.json', 'drive.json', 'storage-plan.json']) assert.ok(!existsSync(join(root, '.onecrew', f)), `${f} is not written`);
  assert.match(said.join('\n'), /Nothing is changed in this run/);
  assert.match(said.join('\n'), /Set ONECREW_DRIVE_KEY to the key file's path/, 'how to connect the Drive is said when none is connected');
});

test('quit stops the run and keeps what is done; the next run carries on from there', async () => {
  const root = workspace();
  const first = await run(root, { 'company:owner-email': 'dana@acme.test', 'company:org': 'quit' });
  assert.equal(employees(root).length, 1, 'the owner added before quitting stays');
  assert.equal(snapshot(root), undefined);
  assert.match(first.said, /Stopped\. What is done is kept; run onecrew company setup to carry on/);
  const next = await run(root, {});
  assert.ok(!next.asked.includes('company:owner'), 'the owner is not asked again');
  assert.equal(snapshot(root)?.org, 'acme');
});

test('without a GitHub sign-in the owner part says how to finish, and parts that act as a person wait', async () => {
  const root = workspace();
  const offline: GitHubApi = { call: () => { throw new Error('gh could not run'); } };
  const { said, results } = await run(root, {}, { api: offline });
  assert.equal(results[0]!.state, 'left');
  assert.match(said, /gh auth login/);
  assert.equal(employees(root).length, 0);
});

test('a person in the registry who is not the signed-in one is not acted for', async () => {
  const root = workspace();
  await run(root, { 'company:owner-email': 'dana@acme.test', 'company:org': 'skip' });
  const lee = await run(root, {}, { api: github('lee', 2002) });
  assert.match(lee.said, /Your GitHub sign-in \(lee\) is not in the registry/);
  assert.ok(!lee.asked.includes('company:org'), 'reading the organization as nobody is not offered');
  assert.equal(snapshot(root), undefined);
});

test('setup has a Company OS step that runs it after saving, or points to it for later', async () => {
  const root = workspace();
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo' }));
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'onecrew-company-setup-home-'));
  const go = async (answers: Record<string, string>) => {
    const said: string[] = [];
    const asked: string[] = [];
    await runSetup({ say: (t) => said.push(...t.split('\n')), ask: async (_q, key) => { asked.push(key); return answers[key] ?? ''; }, ollama: async () => null, company: { api: github(), repos } }, { cwd: root, yes: false, scope: 'company', preset: { standards: 'skip' } });
    return { said: said.join('\n'), asked };
  };
  try {
    const later = await go({});
    assert.match(later.said, /Step 10 of 11: Company OS/);
    assert.match(later.said, /\[10\] Company OS\s+later, with onecrew company setup/);
    assert.match(later.said, /onecrew company setup\s+set up Company OS/, 'the closing list names the command');
    assert.equal(employees(root).length, 0, 'later asks nothing of Company OS');
    const now = await go({ 'company-os': '2', 'company:owner-email': 'dana@acme.test' });
    assert.ok(now.asked.indexOf('company:owner') > now.asked.indexOf('confirm'), 'Company OS runs after the choices are saved');
    assert.equal(employees(root)[0]?.authority, 'company_owner');
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
});

test('help names company setup, and every company command is under its Company OS heading', () => {
  for (const shell of [false, true]) assert.match(everydayHelp({ shell, company: true }), /company setup\s+people, GitHub organization/);
  assert.match(COMPANY_HELP, /^onecrew company setup/);
  const section = HELP.slice(HELP.indexOf('\nCompany OS'), HELP.indexOf('\n\n', HELP.indexOf('\nCompany OS') + 1));
  for (const sub of ['setup', 'decision', 'people', 'repos', 'assets', 'signin', 'scope', 'authority', 'objective', 'drive']) {
    assert.match(section, new RegExp(`\\n  company ${sub}\\b`), `help lists company ${sub}`);
  }
  const out: string[] = [];
  assert.equal(companyCommand(['setup'], workspace(), (t) => out.push(t)), 2);
  assert.match(out.join('\n'), /run it in a terminal/);
});

// ---- filing repositories under products ---------------------------------------------------------------------------

const rich: RepoSource = {
  list: () => [
    R(21, 'acme/acme-erp', { readme: 'npm install; src/ holds the app' }),
    R(22, 'acme/acme-guard', { readme: 'npm install; src/ holds the app' }),
    R(23, 'acme/acme-guard-web', { readme: 'npm install; src/ holds the app' }),
    R(24, 'acme/acme-os', { description: 'confidential business records, restricted' }),
    R(25, 'acme/acme-ved', { description: 'Documentation and handbook' }),
  ],
  teams: () => [{ slug: 'eng', repos: ['acme/acme-erp'] }],
};
const richGithub = (): GitHubApi => ({ call: (m, p) => (p.startsWith('orgs/acme/teams/eng/repos') ? [] : github().call(m, p)) });

test('product code is filed under products, the company OS and documents are not asked as products, and nothing defaults to the owner department unasked', async () => {
  const home = mkdtempSync(join(tmpdir(), 'filing-home-'));
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = home;
  try {
    const root = workspace();
    const { saveCompany } = await import('../src/core/company/identity.ts');
    saveCompany({ owner: 'acme', name: 'Acme', slug: 'acme', os: join(root, '..', 'acme-os'), products: [{ name: 'acme-guard', dir: root }], renamed: [] }, home, null);
    const { drive, top } = google();
    const r = await run(root, { 'company:usual-departments': 'n', 'company:owner-email': 'dana@acme.test', 'company:drive-root': top, 'company:drive-confirm': 'y', 'company:storage-plan': '2' }, { drive: () => drive, repos: rich, api: richGithub() });
    assert.match(r.said, /Not products, so not asked here.*acme\/acme-os \(your company OS\)/);
    assert.match(r.said, /acme\/acme-guard-web\s+product: acme-guard/, 'a repository named after a known product joins it');
    assert.match(r.said, /acme\/acme-erp\s+product: acme-erp/);
    assert.match(r.said, /leadership is the only one so far/);
    const t = tree(root);
    assert.deepEqual(t.products.map((p) => p.id).sort(), ['acme-erp', 'acme-guard']);
    assert.ok(t.products.every((p) => p.parent === 'leadership'));
    assert.deepEqual(t.projects.map((p) => [p.id, p.parent]).sort(), [['acme-erp', 'acme-erp'], ['acme-guard', 'acme-guard'], ['acme-guard-web', 'acme-guard']]);
    // part 4: the company OS is offered and preselected; product code is not offered at all
    assert.match(r.said, /acme\/acme-os\s+your company OS/);
    assert.ok(!/acme\/acme-erp\s+looks like/.test(r.said.split('Company OS 4 of 7')[1] ?? ''), 'filed code is not offered as company knowledge');
    assert.match(r.said, /filed under department:leadership, the only department so far/);
    assert.deepEqual(links(root).map((l) => l.repoId).sort(), [24, 25]);
  } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
});

test('a new company is offered the usual departments with proper names, and its products then go under Engineering', async () => {
  const root = workspace(), { drive, top } = google();
  const r = await run(root, { 'company:owner-email': 'dana@acme.test', 'company:drive-root': top, 'company:drive-confirm': 'y', 'company:storage-plan': '2' }, { drive: () => drive, repos: rich, api: richGithub() });
  assert.match(r.said, /The usual departments: Leadership, Engineering, Product, .*Human Resources/);
  const t = tree(root);
  assert.deepEqual(t.departments.map((d) => d.name).sort(), ['Customer Success', 'Design', 'Engineering', 'Finance', 'Human Resources', 'Leadership', 'Marketing', 'Operations', 'Product', 'Sales']);
  assert.ok(t.products.length && t.products.every((p) => p.parent === 'engineering'), JSON.stringify(t.products));
});

test('filing can be changed per repository or skipped, and what is skipped is named with the command', async () => {
  const root = workspace();
  const { drive, top } = google();
  const base = { 'company:owner-email': 'dana@acme.test', 'company:drive-root': top, 'company:drive-confirm': 'y', 'company:storage-plan': '2' };
  const changed = await run(root, { ...base, 'company:products': '1', 'company:product:1': 'enterprise-resource' }, { drive: () => drive, repos: rich });
  assert.ok(tree(root).products.some((p) => p.id === 'enterprise-resource'), 'a typed name is the product');
  assert.match(changed.said, /product\(s\) made/);
  const skipped = workspace();
  const later = await run(skipped, { ...base, 'company:products': 'skip' }, { drive: () => drive, repos: rich });
  assert.equal(tree(skipped).products.length, 0);
  assert.match(later.said, /not filed under a product yet\.\s+Command: onecrew company scope answer/);
});
