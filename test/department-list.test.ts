// The usual departments: one name for each however it is written, found from a position or a GitHub team, and offered to a company.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { properName, sameDepartment, STANDARD, suggestDepartment } from '../src/core/company/department-list.ts';
import { addStandard, departments, misplaced, standardDepartments, USUAL } from '../src/core/company/departments.ts';
import { addEmployee, importSnapshot } from '../src/core/company/people.ts';
import { companyLayout } from '../src/core/drive/grants.ts';

const root = (): string => mkdtempSync(join(tmpdir(), 'crew-dept-'));

test('a department is one, however it is written, and its name has its capitals', () => {
  assert.equal(sameDepartment('HR', 'Human Resources'), true);
  assert.equal(sameDepartment('hr', 'it'), false);
  assert.equal(sameDepartment('', ''), false);
  assert.deepEqual(['hr', 'leadership', 'customer-care', 'R&D', 'QA'].map(properName), ['Human Resources', 'Leadership', 'Customer Care', 'R&D', 'QA']);
});

test('a position decides before a team, and what points to two departments decides nothing', () => {
  const units = STANDARD.map((s) => ({ id: s.id, name: s.name }));
  assert.equal(suggestDepartment(units, { position: 'Accountant', teams: ['engineering'] })?.id, 'finance');
  assert.match(suggestDepartment(units, { teams: ['engineering'] })!.why, /GitHub team engineering/);
  assert.equal(suggestDepartment(units, { teams: ['engineering', 'finance'] }), undefined);
  assert.equal(suggestDepartment(units, { position: 'x' }), undefined);
  assert.equal(suggestDepartment([{ id: 'eng', name: 'Eng' }], { position: 'Accountant' }), undefined, 'a department the company does not have is not suggested');
});

test('a company adds the usual departments, keeps its own, and its Drive has a folder for each', () => {
  const r = root();
  addEmployee(r, { id: 'boss', githubId: 1, login: 'boss', email: 'boss@acme.test', department: 'leadership', position: 'CEO', authority: 'company_owner' });
  addEmployee(r, { id: 'pay', githubId: 2, login: 'pay', email: 'pay@acme.test', department: 'leadership', position: 'Accountant', authority: 'employee' });
  importSnapshot(r, { version: 1, org: 'acme', importedAt: 'x', teams: [] } as never);
  const added = addStandard(r, USUAL, 'boss');
  assert.equal(added.length, USUAL.length);
  assert.deepEqual(addStandard(r, USUAL, 'boss'), [], 'a second time adds nothing');
  assert.ok(departments(r).every((d) => d.name[0] === d.name[0]!.toUpperCase()));
  assert.ok(standardDepartments(r).filter((s) => s.usual).every((s) => s.there));
  const folders = companyLayout(r).filter((e) => e.template === 'departments/{department}').map((e) => e.name).sort();
  assert.deepEqual(folders, departments(r).map((d) => d.name).sort());
  assert.deepEqual(misplaced(r).map((m) => [m.id, m.to]), [['pay', 'finance']]);
  assert.throws(() => addStandard(r, ['wizards'], 'boss'), /not a standard department/);
  assert.throws(() => addStandard(r, USUAL, 'pay'));
});
