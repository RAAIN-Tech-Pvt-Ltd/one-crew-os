// The company a product belongs to is read from git, confirmed, and kept: one company OS for all products, a rename that
// is planned and reversible, and a repeat setup that keeps what is saved unless a step is named.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  addProductToOs, companyName, executeRename, findCompanyOs, loadCompany, looksLikeCompanion, neighbours, parseRemote, planRename, saveCompany, type Run,
} from '../src/core/company/identity.ts';
import { dataHome, workspacePaths } from '../src/core/paths.ts';
import { runSetup } from '../src/core/setup.ts';
import { loadConfig, registerWorkspace } from '../src/core/workspace.ts';

const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' });
/** A repository under `parent` whose origin is `url`. */
const repo = (parent: string, name: string, url?: string): string => {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  if (url) git(dir, 'remote', 'add', 'origin', url);
  return dir;
};
const home = () => mkdtempSync(join(tmpdir(), 'identity-home-'));
const withHome = async <T>(h: string, body: () => Promise<T>): Promise<T> => {
  const previous = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = h;
  try { return await body(); } finally { if (previous === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = previous; }
};

test('the owner is read from https, ssh and scp-style remotes', () => {
  for (const url of ['https://github.com/RAAIN-Tech-Pvt-Ltd/raain-guard.git', 'git@github.com:RAAIN-Tech-Pvt-Ltd/raain-guard.git', 'ssh://git@github.com/RAAIN-Tech-Pvt-Ltd/raain-guard']) {
    assert.deepEqual({ ...parseRemote(url) }, { host: 'github.com', owner: 'RAAIN-Tech-Pvt-Ltd', repo: 'raain-guard', url });
  }
  assert.equal(parseRemote('not a url'), null);
});

test('a legal name gives the name people use and the slug folders use', () => {
  assert.deepEqual(companyName('RAAIN-Tech-Pvt-Ltd'), { name: 'RAAIN', slug: 'raain' });
  assert.deepEqual(companyName('acme'), { name: 'acme', slug: 'acme' });
  assert.deepEqual(companyName('Tech'), { name: 'Tech', slug: 'tech' }, 'a name made only of legal words is kept whole');
});

test('beside a product: same owner is a product or the company OS, another owner or none is left out', () => {
  const parent = mkdtempSync(join(tmpdir(), 'identity-near-'));
  const root = repo(parent, 'acme-app', 'https://github.com/Acme/acme-app.git');
  repo(parent, 'acme-api', 'https://github.com/acme/acme-api.git');
  repo(parent, 'acme-internal', 'https://github.com/Acme/acme-internal.git');
  repo(parent, 'client-work', 'https://github.com/Client/client-work.git');
  repo(parent, 'scratch');
  mkdirSync(join(parent, 'not-a-repo'));
  const n = neighbours(root, 'Acme');
  assert.deepEqual(n.same.map((s) => s.name), ['acme-api']);
  assert.deepEqual(n.companions.map((s) => s.name), ['acme-internal']);
  assert.deepEqual(n.other.map((s) => s.name).sort(), ['client-work', 'scratch']);
  assert.equal(looksLikeCompanion('acme-os'), true);
  assert.equal(looksLikeCompanion('acme-api'), false);
  assert.equal(findCompanyOs(null, 'acme', n).path, join(parent, 'acme-internal'));
  assert.equal(findCompanyOs(null, 'other', n).path, null, 'a companion-looking folder of another name is shown, never assumed');
});

test('a product gets its folder in the company OS once, and is listed', () => {
  const os = mkdtempSync(join(tmpdir(), 'identity-os-'));
  mkdirSync(join(os, 'products'));
  assert.ok(addProductToOs(os, 'Acme App').length > 0);
  assert.ok(existsSync(join(os, 'products', 'acme-app', 'status.md')));
  assert.match(readFileSync(join(os, 'products', 'README.md'), 'utf8'), /acme-app/);
  assert.deepEqual(addProductToOs(os, 'acme-app'), [], 'a second run writes nothing');
});

/** git and gh as one program that answers what the plan needs, and records what it was asked to change. */
const fake = (o: { dirty?: boolean; ghFails?: boolean } = {}): Run & { calls: string[] } => {
  const calls: string[] = [];
  const run = ((cmd: string, args: string[]) => {
    const line = `${cmd} ${args.join(' ')}`;
    if (cmd === 'git' && args.includes('status')) return { ok: true, out: o.dirty ? ' M file' : '' };
    if (cmd === 'git' && args.includes('rev-list')) return { ok: false, out: 'no upstream' };
    if (cmd === 'gh' && (args[0] === '--version' || args[0] === 'auth')) return { ok: true, out: '' };
    calls.push(line);
    if (cmd === 'gh') return o.ghFails ? { ok: false, out: 'HTTP 403' } : { ok: true, out: '' };
    return { ok: true, out: '' };
  }) as Run & { calls: string[] };
  run.calls = calls;
  return run;
};

test('a rename is refused for uncommitted work and for a name that is taken', () => {
  const parent = mkdtempSync(join(tmpdir(), 'identity-ren-'));
  const from = repo(parent, 'acme-internal', 'https://github.com/Acme/acme-internal.git');
  mkdirSync(join(parent, 'acme-os'));
  assert.match(planRename(from, 'acme-os', fake()).problems.join(), /already exists/);
  assert.match(planRename(from, 'acme-new', fake({ dirty: true })).problems.join(), /not committed/);
  assert.match(planRename(from, 'bad name', fake()).problems.join(), /not a usable folder name/);
  const refused = executeRename(planRename(from, 'acme-os', fake()), { run: fake(), home: home() });
  assert.match(refused.failed ?? '', /not started/);
  assert.ok(existsSync(from), 'a refused rename moves nothing');
});

test('a rename moves the folder, the GitHub repository and every saved path, and tells what it cannot reach', () => {
  const parent = mkdtempSync(join(tmpdir(), 'identity-ren-'));
  const h = home();
  const product = repo(parent, 'acme-app', 'https://github.com/Acme/acme-app.git');
  const from = repo(parent, 'acme-internal', 'https://github.com/Acme/acme-internal.git');
  registerWorkspace(product, [from], h, null);
  saveCompany({ owner: 'Acme', name: 'Acme', slug: 'acme', os: from, products: [], renamed: [] }, h, null);
  const run = fake();
  const plan = planRename(from, 'acme-os', run);
  assert.deepEqual(plan.problems, []);
  assert.ok(plan.steps.some((s) => /Acme\/acme-internal to Acme\/acme-os on GitHub/.test(s)));
  const r = executeRename(plan, { run, home: h, company: loadCompany('Acme', h) });
  assert.equal(r.failed, null);
  const to = join(parent, 'acme-os');
  assert.ok(existsSync(to) && !existsSync(from));
  assert.ok(run.calls.some((c) => c.startsWith('gh repo rename acme-os --repo Acme/acme-internal')));
  assert.ok(run.calls.some((c) => c.includes('remote set-url origin https://github.com/Acme/acme-os.git')));
  assert.equal(loadCompany('Acme', h)?.os, to);
  assert.equal(loadCompany('Acme', h)?.renamed[0]?.from, from);
  assert.ok(r.remaining.some((t) => /other computers/.test(t)));
  const reg = JSON.parse(readFileSync(join(h, 'workspaces.json'), 'utf8')) as { workspaces: { companions: string[] }[] };
  assert.deepEqual(reg.workspaces[0]!.companions, [to]);
});

test('when GitHub refuses, the folder is put back and nothing else changed', () => {
  const parent = mkdtempSync(join(tmpdir(), 'identity-ren-'));
  const from = repo(parent, 'acme-internal', 'https://github.com/Acme/acme-internal.git');
  const r = executeRename(planRename(from, 'acme-os', fake({ ghFails: true })), { run: fake({ ghFails: true }), home: home() });
  assert.match(r.failed ?? '', /GitHub did not rename/);
  assert.ok(existsSync(from) && !existsSync(join(parent, 'acme-os')));
  assert.ok(r.done.some((d) => /folder was put back/.test(d)));
});

test('a remote that is not on GitHub renames the folder only, and says so', () => {
  const parent = mkdtempSync(join(tmpdir(), 'identity-ren-'));
  const from = repo(parent, 'acme-internal', 'https://git.example.com/Acme/acme-internal.git');
  const plan = planRename(from, 'acme-os', fake());
  assert.equal(plan.remote, null);
  assert.match(plan.remoteNote ?? '', /not GitHub/);
});

// ---- the setup screens ---------------------------------------------------------------------------------------------

async function runCompanySetup(h: string, root: string, answers: Record<string, string>, yes = false) {
  const asked: string[] = [], said: string[] = [];
  const result = await withHome(h, () => runSetup({
    say: (t) => said.push(t), ask: async (q, key) => { asked.push(key); said.push(q); return answers[key] ?? ''; }, ollama: async () => null,
    ensure: async (tool) => join(root, `stand-in-${tool.command}`), spawnInteractive: async () => 0, signedIn: () => true,
  }, { cwd: root, yes, scope: 'company', preset: { standards: 'skip' } }));
  return { asked, text: said.join('\n'), result };
}

test('setup reads the company from git, finds the old business repository, renames it on request, and files the product in it', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'identity-setup-'));
  const h = home();
  const root = repo(parent, 'acme-app', 'https://github.com/Acme-Tech-Pvt-Ltd/acme-app.git');
  repo(parent, 'acme-internal', 'https://git.example.com/Acme-Tech-Pvt-Ltd/acme-internal.git');
  repo(parent, 'acme-api', 'https://github.com/Acme-Tech-Pvt-Ltd/acme-api.git');
  repo(parent, 'client-work', 'https://github.com/Client/client-work.git');
  const r = await runCompanySetup(h, root, { 'company:os': '2', 'company:rename': 'y', 'company:products': '1' });
  assert.match(r.text, /Your company is Acme \(the GitHub owner Acme-Tech-Pvt-Ltd\)/);
  assert.match(r.text, /We found one: .*acme-internal/);
  assert.match(r.text, /Rename it to acme-os/);
  assert.match(r.text, /Left out, because they belong to someone else.*client-work/);
  const os = join(parent, 'acme-os');
  assert.ok(existsSync(os) && !existsSync(join(parent, 'acme-internal')), 'renamed when saved');
  assert.ok(existsSync(join(os, 'products', 'acme-app', 'status.md')), 'this product has its folder in the company OS');
  assert.ok(existsSync(join(os, 'products', 'acme-api', 'status.md')), 'a confirmed sibling product too');
  const config = loadConfig(workspacePaths(root, h).config);
  assert.equal(config.companions?.business, os);
  assert.deepEqual(config.company, { owner: 'Acme-Tech-Pvt-Ltd', name: 'Acme', slug: 'acme' });
  assert.equal(config.product, 'acme-app');
  assert.equal(loadCompany('Acme-Tech-Pvt-Ltd', h)?.os, os);
  assert.deepEqual(loadCompany('Acme-Tech-Pvt-Ltd', h)?.products.map((p) => p.name).sort(), ['acme-api', 'acme-app']);
});

test('with no company OS, setup proposes <company>-os, never the product name', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'identity-setup-'));
  const h = home();
  const root = repo(parent, 'shop-web', 'https://github.com/Shopco-Inc/shop-web.git');
  const r = await runCompanySetup(h, root, {});
  assert.match(r.text, /Make a new one: shopco-os/);
  assert.ok(existsSync(join(parent, 'shopco-os', 'products', 'shop-web')), 'made by default, with the product inside');
  assert.ok(!existsSync(join(parent, 'shop-web-business')));
});

test('a repeat setup keeps what is saved, says so for each step, and asks only about a step that is named', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'identity-again-'));
  const h = home();
  const root = repo(parent, 'acme-app', 'https://github.com/Acme/acme-app.git');
  await runCompanySetup(h, root, {});
  const first = loadConfig(workspacePaths(root, h).config);
  assert.ok(first.companions?.business, 'the first run saved a company OS');

  const again = await runCompanySetup(h, root, {});
  assert.match(again.text, /Already set up here/);
  assert.match(again.text, /Already set, kept as it is: company Acme, product acme-app/);
  assert.ok(!again.asked.some((k) => k.startsWith('company:')), 'no company question is asked again');
  assert.ok(!again.asked.includes('agent-provider') && !again.asked.includes('check') && !again.asked.includes('autostart'));
  assert.deepEqual(loadConfig(workspacePaths(root, h).config).companions, first.companions, 'nothing was changed');

  const named = await runCompanySetup(h, root, { again: '3' });
  assert.ok(named.asked.includes('company:name'), 'naming step 3 asks it again');
  assert.ok(!named.asked.includes('agent-provider'), 'and only that step');
});

test('--yes on a set-up repository keeps everything and renames nothing', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'identity-yes-'));
  const h = home();
  const root = repo(parent, 'acme-app', 'https://github.com/Acme/acme-app.git');
  repo(parent, 'acme-internal', 'https://github.com/Acme/acme-internal.git');
  await runCompanySetup(h, root, {}, true);
  const again = await runCompanySetup(h, root, {}, true);
  assert.ok(existsSync(join(parent, 'acme-internal')) && !existsSync(join(parent, 'acme-os')));
  assert.match(again.text, /kept as it is/);
  assert.equal(dataHome({ ONECREW_HOME: h } as NodeJS.ProcessEnv), h);
});

test('init files a product in the company OS, and a rename that cannot start leaves the folder and says why', async () => {
  const { initWorkspace } = await import('../src/core/init.ts');
  const parent = mkdtempSync(join(tmpdir(), 'identity-init-'));
  const h = home();
  const root = repo(parent, 'acme-app', 'https://github.com/Acme/acme-app.git');
  const old = repo(parent, 'acme-internal', 'https://github.com/Acme/acme-internal.git');
  const base = { root, cwd: parent, paths: { business: old }, names: {}, skip: ['visuals', 'website'] as ('visuals' | 'website')[], singleRepo: false, create: false, company: { owner: 'Acme', name: 'Acme', slug: 'acme' }, product: 'acme-app' };
  const r = await withHome(h, async () => initWorkspace({ ...base, rename: planRename(old, 'acme-os', fake()), run: fake({ dirty: true }) }));
  assert.match(r.rename?.failed ?? '', /not started.*not committed/);
  assert.ok(existsSync(old) && !existsSync(join(parent, 'acme-os')), 'the folder stays where it was');
  assert.equal(r.companions.find((c) => c.role === 'business')?.path, old, 'and is still the business folder');
  assert.ok(existsSync(join(old, 'products', 'acme-app', 'status.md')));
});

test('a repository is told apart as the company OS, company knowledge, or a product code, and joins the product its name starts with', async () => {
  const { kindOf, suggestProduct, productId } = await import('../src/core/company/filing.ts');
  const r = (name: string, description = '', readme = '') => ({ id: 1, fullName: `Acme/${name}`, private: true, description, readme });
  assert.equal(kindOf(r('acme-os'), 'acme-os'), 'company-os');
  assert.equal(kindOf(r('handbook', 'Company handbook and policies'), 'acme-os'), 'knowledge');
  assert.equal(kindOf(r('acme-app', '', 'npm install; src/'), 'acme-os'), 'code');
  assert.equal(suggestProduct('acme-guard-web', ['acme-guard'], ['acme-guard-web', 'acme-erp']), 'acme-guard');
  assert.equal(suggestProduct('acme-guard-web', [], ['acme-guard', 'acme-guard-web']), 'acme-guard', 'or the other repository it starts with');
  assert.equal(suggestProduct('acme-erp', ['acme'], ['acme-erp']), 'acme', 'a known product wins over a name of its own');
  assert.equal(suggestProduct('Acme ERP!', [], []), 'acme-erp-');
  assert.equal(productId('  '), 'product');
});
