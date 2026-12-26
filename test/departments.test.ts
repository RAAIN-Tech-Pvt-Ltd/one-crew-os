import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { companyCommand } from '../src/core/company/cli.ts';
import { addDepartment, changeDepartment, departments, movePerson, removeDepartment } from '../src/core/company/departments.ts';
import { addEmployee, employees, setStatus } from '../src/core/company/people.ts';
import { addUnit, tree } from '../src/core/company/scopes.ts';
import { companyPagesApi } from '../src/web/company-pages.ts';

const base = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'crew-dept-'));
  addEmployee(root, { id: 'dana', githubId: 101, login: 'dana', email: 'dana@acme.test', department: 'Finance', position: 'CFO', authority: 'company_owner' });
  addEmployee(root, { id: 'lee', githubId: 102, login: 'lee', email: 'lee@acme.test', department: 'engineering', position: 'Engineer', authority: 'employee', manager: 'dana' });
  addEmployee(root, { id: 'kim', githubId: 103, login: 'kim', email: 'kim@acme.test', department: 'engineering', position: 'Lead', authority: 'department_lead' });
  return root;
};
const of = (root: string, id: string): string => employees(root).find((e) => e.id === id)!.department;

test('a department is there as soon as a person names it, and its people follow them', () => {
  const root = base();
  assert.deepEqual(departments(root).map((d) => [d.id, d.name, d.people.map((p) => p.id), d.recorded]), [['engineering', 'engineering', ['lee', 'kim'], false], ['finance', 'Finance', ['dana'], false]]);
  setStatus(root, 'lee', 'offboarded');
  assert.deepEqual(departments(root)[0]!.people.map((p) => p.id), ['kim'], 'who left is in none');
});

test('a department is added with its lead and people, renamed, and closed only when nobody is left without one', () => {
  const root = base();
  const d = addDepartment(root, { name: 'People & Culture', lead: 'kim', people: ['lee'] }, 'dana');
  assert.deepEqual([d.id, d.lead, d.people.map((p) => p.id)], ['people-culture', 'kim', ['lee', 'kim']]);
  assert.throws(() => addDepartment(root, { name: 'people & culture' }, 'dana'), /already a department/);
  assert.throws(() => addDepartment(root, { name: 'Ops', people: ['nobody'] }, 'dana'), /no active employee nobody/);
  assert.equal(departments(root).some((x) => x.id === 'ops'), false, 'a refusal adds nothing');
  changeDepartment(root, d.id, { name: 'People', lead: '' }, 'dana');
  assert.deepEqual(tree(root).departments, [{ id: 'people-culture', name: 'People' }]);
  addUnit(root, 'product', 'handbook', { parent: 'people-culture' });
  assert.throws(() => removeDepartment(root, 'people-culture', undefined, 'dana'), /has 2 people and 1 product: say which department takes them/);
  assert.throws(() => removeDepartment(root, 'people-culture', 'people-culture', 'dana'), /no other department/);
  assert.match(removeDepartment(root, 'people-culture', 'finance', 'dana'), /closed; what it had is in Finance/);
  assert.deepEqual([of(root, 'lee'), of(root, 'kim'), tree(root).products[0]!.parent], ['finance', 'finance', 'finance']);
});

test('only an owner or administrator changes departments, and nobody reports to someone under them', () => {
  const root = base();
  assert.throws(() => addDepartment(root, { name: 'Ops' }), /say who you are/);
  assert.throws(() => addDepartment(root, { name: 'Ops' }, 'kim'), /changed by a company owner or a system administrator; kim is department lead/);
  assert.throws(() => movePerson(root, 'lee', { department: 'nowhere' }, 'dana'), /add it first/);
  assert.throws(() => movePerson(root, 'dana', { manager: 'lee' }, 'dana'), /lee reports to dana/);
  assert.throws(() => movePerson(root, 'dana', { manager: 'dana' }, 'dana'), /reports to/);
  assert.equal(movePerson(root, 'lee', { department: 'finance', position: 'Analyst', manager: '' }, 'dana').manager, undefined);
  assert.equal(employees(root).find((e) => e.id === 'lee')!.authority, 'employee', 'a move changes no authority');
});

test('departments are kept from the page under the rules of the terminal', async () => {
  const root = base(), page = companyPagesApi(root), run = async (n: string, b: Record<string, unknown>) => (await page.actions[n]!.run(b)) as { said: string };
  assert.equal(page.actions['department-remove']!.confirm, true);
  await assert.rejects(run('department-add', { name: 'Ops' }), /say who you are/);
  assert.match((await run('department-add', { name: 'Ops', lead: 'kim', by: 'dana' })).said, /Ops is added with 1 person/);
  assert.match((await run('people-move', { people: ['lee', 'dana'], department: 'ops', by: 'dana' })).said, /2 people moved/);
  await assert.rejects(run('people-move', { people: ['lee', 'gone'], department: 'finance', by: 'dana' }), /no active employee gone/);
  assert.equal(of(root, 'lee'), 'ops', 'one wrong name moves nobody');
  const seen = (page.endpoints.people!(new URLSearchParams()) as { departments: object[] }).departments;
  assert.deepEqual(seen, [{ id: 'ops', name: 'Ops', lead: 'kim', people: ['dana', 'lee', 'kim'], products: [] }]);
  const said: string[] = [];
  const say = (...a: string[]): number => companyCommand(a, root, (l) => said.push(l));
  assert.equal(say('department', 'add', 'Sales', '--person', 'lee', '--as', 'dana'), 0);
  assert.equal(say('department', 'show', 'sales'), 0);
  assert.equal(say('people', 'move', 'lee', '--department', 'ops', '--manager', 'kim', '--as', 'dana'), 0);
  assert.equal(say('department', 'remove', 'sales', '--as', 'dana'), 0);
  assert.deepEqual(said, ['Sales (sales) is added with 1 person.', 'Sales (sales), no lead', '  lee              Engineer', 'lee: Engineer, ops, reports to kim', 'Sales is closed.']);
});
