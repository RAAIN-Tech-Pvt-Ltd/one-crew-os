import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { companyCommand } from '../src/core/company/cli.ts';
import { approve, effective, find, importHistorical, list, propose, supersede } from '../src/core/company/decisions.ts';

const make = (): string => { const r = mkdtempSync(join(tmpdir(), 'crew-dec-')); mkdirSync(join(r, 'policies')); writeFileSync(join(r, 'policies', 'leave.md'), 'v1'); return r; };
const owner = { id: 'dana', kind: 'human' as const, authority: 'company_owner' };
const bot = { id: 'planner', kind: 'agent' as const };

test('an agent-proposed decision cannot reach approved without a human approver', () => {
  const root = make();
  const d = propose(root, { title: 'Leave policy', action: 'policy', artifact: 'policies/leave.md', by: bot });
  assert.throws(() => approve(root, d.id, { ...bot, authority: 'company_owner' }, 'ok'), /an agent never approves/);
  assert.equal(find(root, d.id)!.status, 'proposed');
  assert.equal(approve(root, d.id, owner, 'reviewed').status, 'approved');
  assert.equal(find(root, d.id)!.approval!.by, 'dana');
});

test('the proposer cannot approve their own decision, and the action decides who may', () => {
  const root = make();
  const d = propose(root, { title: 'Raise', action: 'compensation', by: { id: 'dana', kind: 'human' } });
  assert.throws(() => approve(root, d.id, owner, 'mine'), /person who proposed a decision cannot approve/);
  assert.throws(() => approve(root, d.id, { id: 'lee', kind: 'human', authority: 'department_lead' }, 'x'), /compensation decisions are approved by company_owner/);
  assert.throws(() => approve(root, d.id, { id: 'lee', kind: 'human' }, 'x'), /not stated/);
});

test('changing the artifact after approval makes the approval stale, and re-approving covers the new version', () => {
  const root = make();
  const d = propose(root, { title: 'Leave policy', action: 'policy', artifact: 'policies/leave.md', by: bot });
  approve(root, d.id, owner, 'v1 reviewed');
  assert.equal(effective(root, find(root, d.id)!), 'approved');
  writeFileSync(join(root, 'policies', 'leave.md'), 'v2 changed');
  assert.equal(effective(root, find(root, d.id)!), 'stale');
  const out: string[] = [];
  companyCommand(['decision', 'show', d.id], root, (t) => out.push(t));
  assert.match(out.join('\n'), /STALE/);
  assert.equal(approve(root, d.id, owner, 'v2 reviewed').status, 'approved');
  assert.equal(effective(root, find(root, d.id)!), 'approved');
});

test('a decision found in old text is historical_unverified and stays so until a person approves it', () => {
  const root = make();
  const [d] = importHistorical(root, [{ title: 'We agreed to use Postgres', source: 'minutes-2024.md' }], bot);
  assert.equal(d!.status, 'historical_unverified');
  assert.equal(d!.approval, undefined);
  assert.throws(() => approve(root, d!.id, bot, 'x'), /agent never approves/);
  assert.equal(approve(root, d!.id, owner, 'confirmed with the minutes author').status, 'approved');
});

test('supersede needs an approved current replacement; the CLI refuses an unnamed actor', () => {
  const root = make();
  const a = propose(root, { title: 'A', action: 'other', by: bot });
  const b = propose(root, { title: 'B', action: 'other', by: bot });
  approve(root, a.id, owner, 'ok');
  assert.throws(() => supersede(root, a.id, b.id), /must be an approved, current decision/);
  approve(root, b.id, owner, 'ok');
  assert.equal(supersede(root, a.id, b.id).status, 'superseded');
  assert.deepEqual(find(root, b.id)!.supersedes, [a.id]);
  const out: string[] = [];
  assert.equal(companyCommand(['decision', 'propose', 'X'], root, (t) => out.push(t)), 2);
  assert.match(out.join('\n'), /needs --as/);
  assert.equal(list(root).length, 2);
});
