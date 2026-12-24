import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addEmployee } from '../src/core/company/people.ts';
import { connect, discover, planConnect, type RepoInfo } from '../src/core/company/repos.ts';
import { scopeCommand } from '../src/core/company/scopes-cli.ts';
import { addUnit, answer, chain, effectivePolicy, setPolicy, tree, validate } from '../src/core/company/scopes.ts';
import { applyImport, planImport } from '../src/core/company/scopes-import.ts';

const dir = (): string => mkdtempSync(join(tmpdir(), 'crew-scopes-'));
const file = (root: string): string => join(root, '.onecrew', 'company', 'scopes.json');
const sample = (root: string): void => {
  addUnit(root, 'department', 'eng', { name: 'Engineering' });
  addUnit(root, 'product', 'portal', { parent: 'eng' });
  addUnit(root, 'project', 'portal-web', { parent: 'portal' });
};

test('a single-repository setup has one implicit project and no scopes file', () => {
  const root = dir();
  const t = tree(root);
  assert.equal(t.implicit, true);
  assert.deepEqual(t.projects.map((p) => p.id), ['workspace']);
  assert.deepEqual(chain(t, 'project:workspace'), ['project:workspace', 'company']);
  const out: string[] = [];
  assert.equal(scopeCommand(['list'], root, (l) => out.push(l)), 0);
  assert.match(out.join('\n'), /implicit: no scopes file/);
  assert.equal(existsSync(file(root)), false);
});

test('the tree validates parents, ids and repositories held by two projects', () => {
  const root = dir();
  sample(root);
  assert.deepEqual(chain(tree(root), 'project:portal-web'), ['project:portal-web', 'product:portal', 'department:eng', 'company']);
  assert.throws(() => addUnit(root, 'project', 'orphan', {}), /must belong to an existing product/);
  assert.throws(() => addUnit(root, 'product', 'Bad Id', { parent: 'eng' }), /lower-case/);
  assert.throws(() => addUnit(root, 'department', 'eng', {}), /defined twice/);
  const t = tree(root);
  t.projects.push({ id: 'other', name: 'other', parent: 'portal', repos: ['acme/x'] });
  t.projects[0]!.repos = ['ACME/x'];
  assert.match(validate(t).join('\n'), /acme\/x is in both/);
});

test('policy inherits downward and a narrower level may only tighten it', () => {
  const root = dir();
  sample(root);
  setPolicy(root, 'company', { spendLimit: 500, allow: { 'web-terminal': false } });
  setPolicy(root, 'department:eng', { spendLimit: 200 });
  assert.throws(() => setPolicy(root, 'product:portal', { spendLimit: 300 }), /may only tighten/);
  assert.throws(() => setPolicy(root, 'project:portal-web', { allow: { 'web-terminal': true } }), /may only tighten/);
  setPolicy(root, 'product:portal', { spendLimit: 50 });
  assert.deepEqual(effectivePolicy(tree(root), 'project:portal-web'), { spendLimit: 50, allow: { 'web-terminal': false } });
  assert.deepEqual(effectivePolicy(tree(root), 'department:eng'), { spendLimit: 200, allow: { 'web-terminal': false } });
});

test('import proposes departments and certain projects, asks about the rest and remembers the answer', () => {
  const root = dir();
  addEmployee(root, { id: 'u1', githubId: 1, login: 'a', email: 'a@x.io', department: 'Engineering', position: 'dev', authority: 'employee' });
  const repos: RepoInfo[] = [{ id: 1, fullName: 'acme/portal-api', private: true }, { id: 2, fullName: 'acme/tools', private: true }, { id: 3, fullName: 'acme/old', private: true, archived: true }];
  discover(root, 'acme', { list: () => repos });
  connect(root, planConnect(root, 'acme/portal-api', 'department:engineering'), 'u1');
  addUnit(root, 'department', 'engineering', { name: 'Engineering' });
  addUnit(root, 'product', 'portal', { parent: 'engineering' });
  addUnit(root, 'product', 'internal', { parent: 'engineering' });
  let plan = planImport(root);
  assert.deepEqual(plan.departments, []);
  assert.deepEqual(plan.questions.map((q) => q.repo), ['acme/portal-api', 'acme/tools']);
  answer(root, 'acme/tools', 'internal', 'u1');
  plan = planImport(root);
  assert.deepEqual(plan.projects.map((p) => [p.id, p.product]), [['tools', 'internal']]);
  assert.deepEqual(plan.questions.map((q) => q.repo), ['acme/portal-api']);
  assert.deepEqual(applyImport(root, plan), { departments: 0, projects: 1 });
  assert.deepEqual(tree(root).projects.map((p) => [p.id, p.repos]), [['tools', ['acme/tools']]]);
  assert.deepEqual(planImport(root).questions.map((q) => q.repo), ['acme/portal-api']);
});

test('the import is a dry run without --apply, and the only product of a linked department is certain', () => {
  const root = dir();
  addEmployee(root, { id: 'u1', githubId: 1, login: 'a', email: 'a@x.io', department: 'Ops', position: 'lead', authority: 'employee' });
  discover(root, 'acme', { list: () => [{ id: 5, fullName: 'acme/infra', private: true }] });
  connect(root, planConnect(root, 'acme/infra', 'department:ops'), 'u1');
  const out: string[] = [];
  const run = (a: string[]): number => scopeCommand(a, root, (l) => out.push(l));
  assert.equal(run(['import']), 0);
  assert.match(out.join('\n'), /department:ops/);
  assert.match(out.join('\n'), /nothing written/);
  assert.equal(existsSync(file(root)), false);
  assert.equal(run(['import', '--apply']), 0);
  assert.equal(run(['add', 'product', 'platform', '--in', 'ops']), 0);
  out.length = 0;
  assert.equal(run(['import', '--apply']), 0);
  assert.match(out.join('\n'), /project:infra in product:platform   acme\/infra   \(the only product of department:ops/);
  assert.equal(run(['check']), 0);
});
