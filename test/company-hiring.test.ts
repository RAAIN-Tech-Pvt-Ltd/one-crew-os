import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { companyCommand } from '../src/core/company/cli.ts';
import { approve, importHistorical, propose, reject, requireDecision } from '../src/core/company/decisions.ts';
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
  assert.throws(() => hire(root, person('lee', 3), { as: 'dana' }), /needs an approved decision \(--decision <id>\)/);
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
  assert.deepEqual(employees(root).map((e) => e.id), ['dana', 'emp', 'lee']);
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
  assert.equal(add('lee', 2, '--as', 'dana'), 1);
  assert.match(lines.at(-1)!, /needs an approved decision/);
  assert.equal(run('decision', 'propose', 'Hire Lee', '--action', 'hiring', '--as', 'planner', '--agent'), 0);
  assert.equal(run('decision', 'approve', 'D-0001', '--reason', 'agreed', '--as', 'dana'), 0);
  assert.equal(add('lee', 2, '--as', 'dana', '--decision', 'D-0001'), 0);
  assert.match(lines.at(-1)!, /lee added as employee in eng under D-0001/);
});
