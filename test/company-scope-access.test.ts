// Permissions by scope (ADR 0013, decision 3; issue 168): what a person may reach is GitHub's grant held to the scope
// policy's cap, and the most restrictive applicable permission wins.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee, importSnapshot, resolve } from '../src/core/company/people.ts';
import { addRepo, addUnit, setPolicy, tree, validate } from '../src/core/company/scopes.ts';
import { companyCommand } from '../src/core/company/cli.ts';
import { report } from '../src/core/company/roles.ts';
import { meView } from '../src/core/company/me.ts';
import { reachOf } from '../src/core/hub/view.ts';
import { scopeFor } from '../src/core/knowledge/scope.ts';
import type { GitHubApi } from '../src/core/roles/github.ts';

const NOBODY: GitHubApi = { call: () => { throw new Error('not signed in'); } };
const run = (root: string, line: string[]): { code: number; text: string } => { const out: string[] = []; const code = companyCommand(line, root, (t) => out.push(t), NOBODY); return { code, text: out.join('\n') }; };

/** dana owns the company; fin leads finance; alice is an engineer; bob works in finance. One team grants all three both repositories. */
function company(): string {
  const root = mkdtempSync(join(tmpdir(), 'crew-access-'));
  addEmployee(root, { id: 'dana', githubId: 1, login: 'dana', email: 'd@a.test', department: 'finance', position: 'CEO', authority: 'company_owner' });
  addEmployee(root, { id: 'fin', githubId: 2, login: 'fin', email: 'f@a.test', department: 'finance', position: 'Head of finance', authority: 'department_lead' });
  addEmployee(root, { id: 'alice', githubId: 3, login: 'alice', email: 'a@a.test', department: 'eng', position: 'Engineer', authority: 'employee' });
  addEmployee(root, { id: 'bob', githubId: 4, login: 'bob', email: 'b@a.test', department: 'finance', position: 'Accountant', authority: 'employee' });
  importSnapshot(root, { version: 1, org: 'acme', importedAt: new Date().toISOString(), teams: [{ slug: 'all', members: [2, 3, 4], repos: [{ repo: 'acme/ledger', permission: 'write' }, { repo: 'acme/app', permission: 'admin' }] }] });
  addUnit(root, 'department', 'finance', { lead: 'fin' });
  addUnit(root, 'product', 'books', { parent: 'finance' });
  addUnit(root, 'project', 'ledger', { parent: 'books' });
  addRepo(root, 'ledger', 'acme/ledger');
  addUnit(root, 'department', 'eng', {});
  addUnit(root, 'product', 'app', { parent: 'eng' });
  addUnit(root, 'project', 'app', { parent: 'app' });
  addRepo(root, 'app', 'acme/app');
  return root;
}

test('with no policy, what a person may reach is what GitHub grants', () => {
  const root = company();
  const a = resolve(root, 'alice')!;
  assert.deepEqual(a.access, a.repos);
  assert.deepEqual(a.capped, []);
});

test('the lowest applicable cap wins, by profile, for everyone and for people from another department', () => {
  const root = company();
  setPolicy(root, 'company', { access: { '*': 'write' } });
  let a = resolve(root, 'alice')!;
  assert.equal(a.repos['acme/app'], 'admin', 'GitHub still grants admin');
  assert.equal(a.access['acme/app'], 'write', 'the company caps everyone at write');
  assert.deepEqual(a.capped, [{ repo: 'acme/app', granted: 'admin', cap: 'write', scope: 'company' }]);
  setPolicy(root, 'department:finance', { access: { outside: 'none' } });
  a = resolve(root, 'alice')!;
  assert.equal(a.access['acme/ledger'], undefined, 'finance repositories are closed to people from another department');
  assert.deepEqual(a.capped.find((c) => c.repo === 'acme/ledger'), { repo: 'acme/ledger', granted: 'write', cap: 'none', scope: 'department:finance' });
  assert.equal(resolve(root, 'bob')!.access['acme/ledger'], 'write', 'people in finance keep it');
  setPolicy(root, 'project:ledger', { access: { employee: 'read' } });
  assert.equal(resolve(root, 'bob')!.access['acme/ledger'], 'read', 'a project cap on a profile lowers it further');
  assert.equal(resolve(root, 'bob')!.capped.find((c) => c.repo === 'acme/ledger')!.scope, 'project:ledger', 'the narrowest scope that lowered it is named');
  assert.equal(resolve(root, 'fin')!.access['acme/ledger'], 'write', 'a profile the cap does not name keeps its grant');
  setPolicy(root, 'project:ledger', { access: { employee: null } });
  setPolicy(root, 'company', { access: { '*': 'read', employee: 'write' } });
  assert.equal(resolve(root, 'bob')!.access['acme/ledger'], 'read', 'a profile cap above the one for everyone does not lift it');
  setPolicy(root, 'company', { access: { '*': 'write', employee: null } });
  assert.equal(resolve(root, 'bob')!.access['acme/ledger'], 'write', 'clearing a cap restores the grant');
});

test('a policy only takes access away: a narrower level may not raise a cap, and nothing grants what GitHub does not', () => {
  const root = company();
  setPolicy(root, 'company', { access: { '*': 'write' } });
  assert.throws(() => setPolicy(root, 'project:app', { access: { '*': 'admin' } }), /lets everyone hold admin, above the write set above it/);
  assert.throws(() => setPolicy(root, 'department:eng', { access: { employee: 'maintain' } }), /lets employee hold maintain, above the write/);
  setPolicy(root, 'department:finance', { access: { outside: 'read' } });
  assert.throws(() => setPolicy(root, 'project:ledger', { access: { outside: 'write' } }), /may only tighten/);
  assert.throws(() => setPolicy(root, 'company', { access: { everybody: 'read' } as never }), /names 'everybody'/);
  assert.throws(() => setPolicy(root, 'company', { access: { '*': 'owner' } as never }), /is 'owner'/);
  assert.deepEqual(validate(tree(root)), []);
  setPolicy(root, 'company', { access: { '*': 'admin' } });
  assert.equal(resolve(root, 'bob')!.access['acme/ledger'], 'write', 'a cap above the grant changes nothing');
  assert.equal(resolve(root, 'dana')!.access['acme/ledger'], undefined, 'and grants nothing GitHub does not');
});

test('a company owner sets caps anywhere; a lead only lowers them in their own scopes', () => {
  const root = company();
  assert.match(run(root, ['scope', 'policy', 'department:finance', '--access', 'outside=none', '--as', 'alice']).text, /only a company owner, a system administrator or the lead of department:finance.*alice is employee/);
  assert.match(run(root, ['scope', 'policy', 'department:finance', '--access', 'outside=none']).text, /needs --as <your id>/);
  assert.match(run(root, ['scope', 'policy', 'department:finance', '--access', 'everyone=none', '--as', 'dana']).text, /--access takes <who>=<level>/);
  assert.equal(run(root, ['scope', 'policy', 'department:finance', '--access', 'outside=read', '--as', 'fin']).code, 0, 'the department lead lowers it');
  assert.equal(run(root, ['scope', 'policy', 'project:ledger', '--access', 'employee=read', '--as', 'fin']).code, 0, 'and in a project under it');
  assert.equal(run(root, ['scope', 'policy', 'department:finance', '--access', 'outside=none', '--as', 'fin']).code, 0, 'and lower again');
  assert.match(run(root, ['scope', 'policy', 'department:finance', '--access', 'outside=read', '--as', 'fin']).text, /a lead may only lower.*raising the cap for outside/);
  assert.match(run(root, ['scope', 'policy', 'department:finance', '--access', 'outside=clear', '--as', 'fin']).text, /clearing the cap for outside/);
  assert.match(run(root, ['scope', 'policy', 'department:eng', '--access', '*=read', '--as', 'fin']).text, /lead of department:eng/);
  assert.equal(run(root, ['scope', 'policy', 'department:finance', '--access', 'outside=clear', '--as', 'dana']).code, 0, 'the owner clears it');
  assert.match(run(root, ['scope', 'show', 'project:ledger']).text, /access for employee: at most read/);
  const bare = mkdtempSync(join(tmpdir(), 'crew-access-bare-'));
  assert.match(run(bare, ['scope', 'policy', 'company', '--access', '*=read', '--as', 'dana']).text, /no employee registry exists/);
});

test('search, the hub, me, people show and the security reviewer go by what the policy allows', () => {
  const root = company();
  for (const a of [['init', '-q'], ['remote', 'add', 'origin', 'https://github.com/acme/ledger.git']]) spawnSync('git', ['-C', root, ...a]);
  assert.equal(scopeFor(root, 'alice').who, 'alice', 'before the cap alice may search the ledger');
  assert.equal(reachOf(tree(root), resolve(root, 'alice')!) instanceof Set && (reachOf(tree(root), resolve(root, 'alice')!) as Set<string>).has('project:ledger'), true);
  setPolicy(root, 'department:finance', { access: { outside: 'none' } });
  assert.throws(() => scopeFor(root, 'alice'), /alice may not read acme\/ledger: their teams grant it, but the company's scope policy does not allow it/);
  assert.equal(scopeFor(root, 'bob').who, 'bob');
  const reach = reachOf(tree(root), resolve(root, 'alice')!) as Set<string>;
  assert.equal(reach.has('project:ledger'), false, 'the hub shows alice only totals for the ledger');
  assert.equal(reach.has('project:app'), true);
  const me = meView(root, 'alice', { home: mkdtempSync(join(tmpdir(), 'crew-access-home-')), env: {} });
  assert.deepEqual(me.access.repos.map((r) => r.repo), ['acme/app']);
  assert.equal(me.access.capped.length, 1);
  assert.match(run(root, ['people', 'show', 'alice']).text, /held below GitHub: acme\/ledger: GitHub grants write, the policy at department:finance allows no access/);
  assert.match(report('security-reviewer', root).join('\n'), /GitHub grants more than the scope policy allows: tighten the team[\s\S]*alice: acme\/ledger: GitHub grants write, the policy at department:finance allows no access/);
});
