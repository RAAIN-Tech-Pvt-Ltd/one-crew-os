// The company's settings: one list, changed by the same functions from a command, a page and the server.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { companyCommand } from '../src/core/company/cli.ts';
import { hiringApprovals } from '../src/core/company/decisions.ts';
import { addEmployee, type Profile } from '../src/core/company/people.ts';
import { companySettings } from '../src/core/company/settings.ts';
import { importSnapshot, resolve } from '../src/core/company/people.ts';
import { GitHubWork, type Gh } from '../src/core/host/github-work.ts';
import { readSettings } from '../src/core/roles/pack.ts';
import { companyPagesApi } from '../src/web/company-pages.ts';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'company-settings-'));
const person = (root: string, id: string, n: number, authority: Profile): void => { addEmployee(root, { id, githubId: n, login: id, email: `${id}@acme.test`, department: 'eng', position: 'x', authority }); };

test('the company settings read and change the same rules in the terminal and in the browser', async () => {
  const root = tmp(), out: string[] = [], cli = (...a: string[]) => { out.length = 0; return companyCommand(['settings', ...a], root, (t) => out.push(t)); };
  person(root, 'boss', 1, 'company_owner');
  person(root, 'dev', 2, 'employee');
  const value = (k: string) => companySettings(root).find((s) => s.key === k)!.value, page = companyPagesApi(root).actions['company-setting']!;
  assert.equal(page.confirm, true);

  assert.equal(cli('set', 'name', 'Acme Labs', '--as', 'boss'), 0, out.join('\n'));
  assert.equal(cli('set', 'objectives', 'Ten customers', 'Open source', '--as', 'boss'), 0);
  assert.deepEqual([value('name'), value('objectives')], ['Acme Labs', 'Ten customers\nOpen source']);
  assert.equal(cli(), 0);
  assert.match(out.join('\n'), /objectives +Ten customers, Open source/);

  assert.match(((await page.run({ key: 'hiring', value: '2', by: 'boss' })) as { said: string }).said, /Adding a person needs/);
  assert.equal(hiringApprovals(root), 2);
  await page.run({ key: 'budgets', value: 'architect 5\nqa: 2.5', by: 'boss' });
  await page.run({ key: 'answer-within', value: 'high 12h', by: 'boss' });
  assert.deepEqual([readSettings(root).budgets, readSettings(root).escalation], [{ architect: 5, qa: 2.5 }, { high: '12h' }]);

  assert.equal(cli('set', 'name', 'Mine', '--as', 'dev'), 1);
  assert.match(out[0]!, /only company_owner or system_administrator/);
  for (const [k, v, why] of [['answer-within', 'high soon', /duration/], ['answer-within', 'later 2d', /critical, high/], ['budgets', 'architect a-lot', /not an amount/], ['repositories', 'shop', /owner\/name/], ['hiring', '3', /1 or 2/], ['name', '', /1 to 100/], ['constructor', 'x', /no company setting/]] as const) {
    await assert.rejects(async () => page.run({ key: k, value: v, by: 'boss' }), why, `${k} ${v}`);
  }
  assert.deepEqual(readSettings(root).escalation, { high: '12h' }, 'a refused value changes nothing');
});

test('a server shows a person\'s projects and the health of a repository from GitHub alone', async () => {
  const root = tmp();
  person(root, 'dev', 2, 'employee');
  importSnapshot(root, { version: 1, org: 'acme', importedAt: 'x', teams: [{ slug: 'web', members: [2], repos: [{ repo: 'acme/shop', permission: 'write' }, { repo: 'acme/gone', permission: 'read' }] }] });
  const asked: string[] = [];
  const gh: Gh = async (_m, path, body) => {
    asked.push(path);
    if (path === 'graphql') {
      const q = (body as { query: string }).query;
      if (q.includes('"gone"')) throw new Error('GitHub refused POST graphql: not found');
      return { data: { r0: { url: 'https://github.com/acme/shop', pushedAt: '2026-12-20T00:00:00Z', pullRequests: { totalCount: 2 }, issues: { totalCount: 3 }, latestRelease: null, defaultBranchRef: { target: { committedDate: '2026-12-20T00:00:00Z', statusCheckRollup: { state: 'FAILURE' } } } } } };
    }
    if (path === 'repos/acme/shop') return { default_branch: 'main' };
    if (path.includes('/actions/runs')) return { workflow_runs: [{ name: 'CI', status: 'completed', conclusion: 'success', updated_at: 'x', html_url: 'https://github.com/a' }, { name: 'CI', status: 'completed', conclusion: 'failure' }] };
    if (path.endsWith('/contents/')) return [{ name: 'README.md' }];
    if (path.endsWith('/branches/main')) return { protected: true };
    throw new Error('GitHub refused: 403');
  };
  const work = new GitHubWork({ root, gh }), dev = resolve(root, 'dev')!;
  const p = await work.projects(dev) as { projects: { name: string; repos: { repo: string; pulls?: number; problem?: string; run?: { state: string } }[] }[] };
  const [gone, shop] = p.projects[0]!.repos;
  assert.match(gone!.problem!, /not found/, 'one repository GitHub refuses does not hide the others');
  assert.deepEqual([shop!.repo, shop!.pulls, shop!.run!.state], ['acme/shop', 2, 'failure']);
  const q = await work.quality(dev, 'acme/shop') as { checks: { name: string; state: string }[]; noAlerts?: string; protected: boolean; rules: { ok: boolean }[] };
  assert.deepEqual(q.checks.map((c) => [c.name, c.state]), [['CI', 'success']], 'only the newest run of each workflow');
  assert.match(q.noAlerts!, /Dependabot/);
  assert.deepEqual([q.protected, q.rules.map((r) => r.ok)], [true, [true, false, false, true]]);
  const before = asked.length;
  await assert.rejects(work.quality(dev, 'acme/secret'), /not one your teams have/);
  assert.equal(asked.length, before);
});
