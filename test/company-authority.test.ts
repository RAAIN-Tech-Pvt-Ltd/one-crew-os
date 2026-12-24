import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { companyCommand } from '../src/core/company/cli.ts';
import { approve, authorities, AUTHORITY, find, propose } from '../src/core/company/decisions.ts';
import { hire } from '../src/core/company/hiring.ts';

const make = (): string => mkdtempSync(join(tmpdir(), 'crew-authority-'));
const own = (root: string, body: unknown): void => {
  mkdirSync(join(root, '.onecrew', 'company'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'company', 'authority.json'), typeof body === 'string' ? body : JSON.stringify(body));
};
const bot = { id: 'planner', kind: 'agent' as const };
const lead = { id: 'lee', kind: 'human' as const, authority: 'department_lead' };
const owner = { id: 'dana', kind: 'human' as const, authority: 'company_owner' };
const run = (args: string[], root: string): { code: number; text: string } => { const lines: string[] = []; const code = companyCommand(args, root, (t) => lines.push(t)); return { code, text: lines.join('\n') }; };

test('without a company file the defaults decide who approves', () => {
  const root = make();
  assert.deepEqual(authorities(root), { table: AUTHORITY, overridden: [] });
  const d = propose(root, { title: 'Q1 budget', action: 'budget', by: bot });
  assert.equal(approve(root, d.id, lead, 'within plan').status, 'approved');
});

test('the company file replaces the approvers of each action it names and leaves the others at their defaults', () => {
  const root = make();
  own(root, { version: 1, actions: { budget: ['company_owner'], 'vendor-contract': ['company_owner', 'department_lead'] } });
  const { table, overridden } = authorities(root);
  assert.deepEqual(table.budget, ['company_owner']);
  assert.deepEqual(table.policy, AUTHORITY.policy, 'an action the file does not name keeps its default');
  assert.deepEqual(table['vendor-contract'], ['company_owner', 'department_lead'], 'a new action can be given approvers');
  assert.deepEqual(overridden, ['budget', 'vendor-contract']);

  const budget = propose(root, { title: 'Q1 budget', action: 'budget', by: bot });
  assert.throws(() => approve(root, budget.id, lead, 'within plan'), /budget decisions are approved by company_owner; lee is department_lead/);
  assert.equal(find(root, budget.id)!.status, 'proposed');
  assert.equal(approve(root, budget.id, owner, 'within plan').status, 'approved');

  const contract = propose(root, { title: 'Hosting contract', action: 'vendor-contract', by: bot });
  assert.throws(() => approve(root, contract.id, { id: 'emp', kind: 'human', authority: 'employee' }, 'ok'), /vendor-contract decisions are approved by company_owner or department_lead/);
});

test('a company file with a wrong entry is refused as a whole, and nothing is approved against it', () => {
  const cases: [unknown, RegExp][] = [
    ['{ not json', /is not valid JSON/],
    [[], /must hold an object/],
    [{ version: 2, actions: {} }, /version must be 1/],
    [{ version: 1, actions: { budget: [] } }, /'budget' must list at least one authority profile/],
    [{ version: 1, actions: { budget: ['ceo'] } }, /'budget': 'ceo' is not an authority profile/],
    [{ version: 1, actions: { budget: ['company_owner'], policy: 'company_owner' } }, /'policy' must list at least one/],
    [{ version: 1, actions: { 'Bad Name': ['company_owner'] } }, /'Bad Name' is not an action name/],
    [{ version: 1, actions: {}, approvers: {} }, /unknown field 'approvers'/],
  ];
  for (const [body, why] of cases) {
    const root = make();
    const d = propose(root, { title: 'Q1 budget', action: 'budget', by: bot });
    own(root, body);
    assert.throws(() => authorities(root), why, JSON.stringify(body));
    assert.throws(() => approve(root, d.id, owner, 'ok'), /refused: .*authority\.json/);
    assert.equal(find(root, d.id)!.status, 'proposed');
  }
});

test('hiring follows the company file: a department lead may no longer hire when it names only the owner', () => {
  const root = make();
  const person = (id: string, n: number, authority: 'company_owner' | 'department_lead' | 'employee' = 'employee') => ({ id, githubId: n, login: id, email: `${id}@a.test`, department: 'eng', position: 'Engineer', authority });
  hire(root, person('dana', 1, 'company_owner'));
  const first = propose(root, { title: 'Hire Lee', action: 'hiring', by: bot });
  approve(root, first.id, { id: 'dana', kind: 'human' }, 'ok');
  hire(root, person('lee', 2, 'department_lead'), { as: 'dana', decision: first.id });
  own(root, { version: 1, actions: { hiring: ['company_owner'] } });
  const next = propose(root, { title: 'Hire Kim', action: 'hiring', by: bot });
  approve(root, next.id, { id: 'dana', kind: 'human' }, 'ok');
  assert.throws(() => hire(root, person('kim', 3), { as: 'lee', decision: next.id }), /hiring is approved by company_owner; lee is department_lead/);
  assert.equal(hire(root, person('kim', 3), { as: 'dana', decision: next.id }).id, 'kim');
});

test('company authority lists who approves each action and where that comes from; propose says the same', () => {
  const root = make();
  assert.match(run(['authority'], root).text, /budget\s+company_owner or department_lead\s+default[\s\S]*No company file/);
  own(root, { version: 1, actions: { budget: ['company_owner'] } });
  const shown = run(['authority'], root);
  assert.equal(shown.code, 0);
  assert.match(shown.text, /budget\s+company_owner\s+company file/);
  assert.match(shown.text, /policy\s+company_owner or department_lead\s+default/);
  assert.match(run(['decision', 'propose', 'Q1 budget', '--action', 'budget', '--as', 'planner', '--agent'], root).text, /needs approval by company_owner\./);

  own(root, { version: 1, actions: { budget: ['ceo'] } });
  const bad = run(['authority'], root);
  assert.equal(bad.code, 1);
  assert.match(bad.text, /'ceo' is not an authority profile/);
  const refused = run(['decision', 'propose', 'Q2 budget', '--action', 'budget', '--as', 'planner', '--agent'], root);
  assert.equal(refused.code, 1);
  assert.equal(run(['decision', 'list'], root).text.includes('Q2 budget'), false, 'a broken file refuses the proposal before it is stored');
});
