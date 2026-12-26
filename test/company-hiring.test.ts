import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { companyCommand } from '../src/core/company/cli.ts';
import { approve, find, importHistorical, list, propose, reject, requireDecision, setHiringApprovals, soleApprover } from '../src/core/company/decisions.ts';
import { addDepartment } from '../src/core/company/departments.ts';
import { hire } from '../src/core/company/hiring.ts';
import { employees } from '../src/core/company/people.ts';

const person = (id: string, n: number, authority: 'company_owner' | 'department_lead' | 'employee' = 'employee') => ({ id, githubId: n, login: id, email: `${id}@a.test`, department: 'eng', position: 'Engineer', authority });
const bot = { id: 'planner', kind: 'agent' as const };

test('after the first company owner, adding a person needs an employee who may hire and an approved hiring decision', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-hire-'));
  hire(root, person('dana', 1, 'company_owner'));
  assert.throws(() => hire(root, { ...person('ana', 2), authority: 'company_owner' }), /adding a person is hiring/, 'a second owner is a hire too');
  assert.throws(() => hire(root, person('lee', 3)), /adding a person is hiring; say who you are with --as/);
  assert.throws(() => hire(root, person('lee', 3), { as: 'ghost' }), /ghost is not an active employee/);
  hire(root, person('emp', 4), { as: 'dana', decision: approvedHiring(root) });
  assert.throws(() => hire(root, person('lee', 3), { as: 'emp' }), /hiring is approved by company_owner or department_lead; emp is employee/);
  hire(root, { ...person('boss2', 6), authority: 'department_lead' }, { as: 'dana', decision: approvedHiring(root) });
  assert.throws(() => hire(root, person('lee', 3), { as: 'boss2' }), /needs an approved decision \(--decision <id>\)/, 'a department lead is not an owner, so a decision is needed');
  const other = propose(root, { title: 'Policy', action: 'policy', by: bot });
  approve(root, other.id, { id: 'dana', kind: 'human' }, 'ok');
  assert.throws(() => hire(root, person('lee', 3), { as: 'dana', decision: other.id }), /is a policy decision, not hiring/);
  const waiting = propose(root, { title: 'Hire Lee', action: 'hiring', by: bot });
  assert.throws(() => hire(root, person('lee', 3), { as: 'dana', decision: waiting.id }), /is proposed; it must be approved/);
  approve(root, waiting.id, { id: 'dana', kind: 'human' }, 'budget agreed');
  const lee = hire(root, person('lee', 3), { as: 'dana', decision: waiting.id });
  assert.equal(lee.decision, waiting.id);
  assert.equal(lee.addedBy, 'dana');
  assert.throws(() => hire(root, person('kim', 5), { as: 'dana', decision: waiting.id }), /already added lee; each hire needs its own decision/);
  assert.deepEqual(employees(root).map((e) => e.id), ['dana', 'emp', 'boss2', 'lee']);
});

function approvedHiring(root: string): string {
  const d = propose(root, { title: 'Hire', action: 'hiring', by: bot });
  approve(root, d.id, { id: 'dana', kind: 'human' }, 'ok');
  return d.id;
}

test('with a registry, a person who records a decision must be an active employee; an agent may still propose', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-hire-'));
  hire(root, person('dana', 1, 'company_owner'));
  assert.throws(() => propose(root, { title: 'x', action: 'other', by: { id: 'stranger', kind: 'human' } }), /stranger is not an active employee/);
  assert.throws(() => importHistorical(root, [{ title: 'x', source: 'a.md' }], { id: 'stranger', kind: 'human' }), /not an active employee/);
  const d = propose(root, { title: 'x', action: 'other', by: bot });
  assert.throws(() => reject(root, d.id, { id: 'stranger', kind: 'human' }, 'no'), /not an active employee/);
  assert.equal(reject(root, d.id, { id: 'dana', kind: 'human' }, 'no').status, 'rejected');
  assert.throws(() => requireDecision(root, 'D-9999', 'hiring'), /no decision D-9999/);
});

test('company people add refuses a hire without a decision and records the one it used', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-hire-'));
  const lines: string[] = [];
  const run = (...a: string[]): number => companyCommand(a, root, (t) => lines.push(t));
  const add = (id: string, n: number, ...more: string[]): number => run('people', 'add', id, '--github-id', String(n), '--login', id, '--email', `${id}@a.test`, '--department', 'eng', '--position', 'Eng', '--authority', n === 1 ? 'company_owner' : 'employee', ...more);
  assert.equal(add('dana', 1), 0);
  assert.equal(add('ana', 3, '--as', 'dana'), 0, 'the only approver adds without a decision');
  assert.match(lines.at(-1)!, /ana added as employee in eng under D-0001/);
  assert.equal(run('people', 'add', 'bo', '--github-id', '4', '--login', 'bo', '--email', 'bo@a.test', '--department', 'eng', '--position', 'Eng', '--authority', 'company_owner', '--as', 'dana'), 0, 'another owner');
  assert.equal(run('hiring', 'two', '--as', 'dana'), 0);
  assert.equal(add('lee', 2, '--as', 'dana'), 1, 'when a hire needs two people a decision is needed');
  assert.match(lines.at(-1)!, /needs an approved decision/);
  assert.equal(run('decision', 'propose', 'Hire Lee', '--action', 'hiring', '--as', 'planner', '--agent'), 0);
  assert.equal(run('decision', 'approve', 'D-0003', '--reason', 'agreed', '--as', 'dana'), 0);
  assert.equal(add('lee', 2, '--as', 'dana', '--decision', 'D-0003'), 0);
  assert.match(lines.at(-1)!, /lee added as employee in eng under D-0003/);
});

test('the only person who may approve hiring adds people, and another owner, without a second approver', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-hire-'));
  hire(root, person('dana', 1, 'company_owner'));
  const lee = hire(root, person('lee', 2), { as: 'dana' });
  assert.equal(lee.addedBy, 'dana');
  const d = find(root, lee.decision!)!;
  assert.equal(d.status, 'approved');
  assert.equal(d.approval!.soleApprover, true, 'the record says no one else could approve it');
  assert.equal(soleApprover(root, 'hiring'), 'dana');
  assert.throws(() => hire(root, person('lee', 9), { as: 'dana' }), /employee lee exists/);
  assert.deepEqual(list(root).map((x) => x.status), ['approved', 'archived'], 'a hire that fails leaves no usable decision behind');
  assert.equal(hire(root, person('ana', 3, 'company_owner'), { as: 'dana' }).authority, 'company_owner');
  assert.equal(soleApprover(root, 'hiring'), undefined);
  setHiringApprovals(root, 2, 'dana');
  assert.throws(() => hire(root, person('kim', 4), { as: 'dana' }), /needs an approved decision/);
});

test('a sole approver may approve their own hiring proposal, and nothing else of their own', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-hire-'));
  hire(root, person('dana', 1, 'company_owner'));
  const dana = { id: 'dana', kind: 'human' as const };
  assert.equal(approve(root, propose(root, { title: 'Hire', action: 'hiring', by: dana }).id, dana, 'only me').status, 'approved');
  const pay = propose(root, { title: 'Raise', action: 'compensation', by: dana });
  assert.throws(() => approve(root, pay.id, dana, 'mine'), /person who proposed a decision cannot approve/);
});

test('any one owner hires unless the company asks for two people, and only an owner changes that', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-hire-'));
  hire(root, person('dana', 1, 'company_owner'));
  hire(root, person('bo', 2, 'company_owner'), { as: 'dana' });
  const lee = hire(root, person('lee', 3), { as: 'dana' });
  assert.equal(find(root, lee.decision!)!.approval!.oneOwner, true, 'the record says one owner decided');
  const dana = { id: 'dana', kind: 'human' as const };
  const own = propose(root, { title: 'Hire kim', action: 'hiring', by: dana });
  assert.throws(() => setHiringApprovals(root, 2, 'lee'), /only a company owner/);
  setHiringApprovals(root, 2, 'dana');
  assert.throws(() => approve(root, own.id, dana, 'mine'), /cannot approve it; bo can/);
  assert.throws(() => hire(root, person('kim', 4), { as: 'dana' }), /needs an approved decision/);
  writeFileSync(join(root, '.onecrew', 'company', 'hiring.json'), '{"version":1,"approvals":0}');
  assert.throws(() => hire(root, person('kim', 4), { as: 'dana' }), /needs an approved decision/, 'a broken file never loosens the rule');
  setHiringApprovals(root, 1, 'bo');
  assert.equal(approve(root, own.id, dana, 'mine').status, 'approved');
  const pay = propose(root, { title: 'Raise', action: 'compensation', by: dana });
  assert.throws(() => approve(root, pay.id, dana, 'mine'), /cannot approve it/, 'nothing but hiring');
});

test('a mistyped department is refused once the company has recorded its departments', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-hire-'));
  hire(root, person('dana', 1, 'company_owner'));
  assert.equal(hire(root, { ...person('lee', 2), department: 'sales' }, { as: 'dana' }).department, 'sales', 'none is recorded yet');
  addDepartment(root, { name: 'Engineering', id: 'eng' }, 'dana');
  assert.throws(() => hire(root, { ...person('bo', 3), department: 'enginering' }, { as: 'dana' }), /no department 'enginering'; there are eng, sales/);
  assert.equal(employees(root).length, 2);
});
