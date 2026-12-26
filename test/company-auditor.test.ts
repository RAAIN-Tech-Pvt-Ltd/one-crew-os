// An auditor reads the audit trail and never approves, rejects or answers anything (ADR 0013, issue 255).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { approve, authorities, find, propose, reject } from '../src/core/company/decisions.ts';
import { addEmployee, importSnapshot, PROFILES } from '../src/core/company/people.ts';
import { report } from '../src/core/company/roles.ts';
import { readsAudit } from '../src/core/hub/server.ts';
import { answerItem, storeAt, type Where } from '../src/core/roles/service.ts';
import type { Pack } from '../src/core/roles/pack.ts';
import { recordRun } from '../src/core/roles/store.ts';

const make = (): string => mkdtempSync(join(tmpdir(), 'crew-auditor-'));
const bot = { id: 'planner', kind: 'agent' as const };
const people = (root: string): void => {
  addEmployee(root, { id: 'dana', githubId: 1, login: 'dana', email: 'd@a.test', department: 'ops', position: 'COO', authority: 'company_owner' });
  addEmployee(root, { id: 'ava', githubId: 2, login: 'ava', email: 'a@a.test', department: 'ops', position: 'Internal auditor', authority: 'auditor' });
};

test('auditor is an authority profile a person can be hired with', () => {
  assert.ok((PROFILES as readonly string[]).includes('auditor'));
  const root = make();
  people(root);
  assert.equal(readsAudit('auditor'), true);
  assert.equal(readsAudit('company_owner'), true);
  assert.equal(readsAudit('system_administrator'), true);
  for (const p of ['employee', 'project_owner', 'department_lead']) assert.equal(readsAudit(p), false, `${p} does not read the audit trail`);
});

test('a company file that makes an auditor an approver is refused as a whole', () => {
  const root = make();
  mkdirSync(join(root, '.onecrew', 'company'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'company', 'authority.json'), JSON.stringify({ version: 1, actions: { budget: ['company_owner', 'auditor'] } }));
  assert.throws(() => authorities(root), /'budget': an auditor reads the record and never approves/);
});

test('an auditor in the registry neither approves nor rejects a decision, even one that needs no particular authority', () => {
  const root = make();
  people(root);
  const free = propose(root, { title: 'Team offsite', action: 'other', by: bot });
  assert.throws(() => approve(root, free.id, { id: 'ava', kind: 'human' }, 'fine'), /refused: ava is an auditor; an auditor reads decisions and never approves them/);
  assert.throws(() => approve(root, free.id, { id: 'ava', kind: 'human', authority: 'company_owner' }, 'fine'), /ava is an auditor/, 'the registry decides, not what the caller states');
  assert.throws(() => reject(root, free.id, { id: 'ava', kind: 'human' }, 'no'), /refused: ava is an auditor; an auditor reads decisions and never rejects them/);
  assert.equal(find(root, free.id)!.status, 'proposed');
  assert.equal(approve(root, free.id, { id: 'dana', kind: 'human' }, 'fine').status, 'approved');
});

test('without a registry, a stated auditor profile is refused the same way', () => {
  const root = make();
  const d = propose(root, { title: 'Team offsite', action: 'other', by: bot });
  assert.throws(() => approve(root, d.id, { id: 'ava', kind: 'human', authority: 'auditor' }, 'fine'), /ava is an auditor/);
  assert.throws(() => reject(root, d.id, { id: 'ava', kind: 'human', authority: 'auditor' }, 'no'), /ava is an auditor/);
  assert.equal(approve(root, d.id, { id: 'lee', kind: 'human', authority: 'employee' }, 'fine').status, 'approved');
});

test('an auditor answers no Inbox item, even from a role that has no owners', async () => {
  const w: Where = { root: make(), home: make() };
  people(w.root);
  const st = storeAt(w);
  const pack = { name: 'cfo', outputs: ['inbox'] as Pack['outputs'], autonomy: { inbox: 'act' } as Pack['autonomy'], runner: 'builtin:x', reportsTo: [] as string[] };
  recordRun(st, pack, { findings: [{ subject: 'cash', kind: 'runway', title: 'Runway is under six months', severity: 'high', evidence: [{ source: 'ledger', ref: 'Nov' }] }] }, { roles: ['cfo'], now: 1 });
  const id = st.items()[0]!.id;
  for (const answer of ['done', 'approve', 'reject', 'return'] as const) {
    await assert.rejects(answerItem(w, id, answer, { reason: 'x', now: 2, as: { id: 'ava' } }), /refused: ava is an auditor; an auditor reads the Inbox and never answers it/, answer);
    await assert.rejects(answerItem(w, id, answer, { reason: 'x', now: 2, as: { id: 'ava', authority: 'company_owner' } }), /ava is an auditor/, `${answer}: the registry decides`);
  }
  assert.equal(storeAt(w).items().find((i) => i.id === id)!.status, 'open');
  const ok = await answerItem(w, id, 'done', { now: 2, as: { id: 'dana' } });
  assert.equal(ok.status, 'read');

  const bare: Where = { root: make(), home: make() };
  const s2 = storeAt(bare);
  recordRun(s2, pack, { findings: [{ subject: 'cash', kind: 'runway', title: 'Runway', severity: 'high', evidence: [{ source: 'ledger', ref: 'Nov' }] }] }, { roles: ['cfo'], now: 1 });
  await assert.rejects(answerItem(bare, s2.items()[0]!.id, 'done', { now: 2, as: { id: 'ava', authority: 'auditor' } }), /ava is an auditor/, 'without a registry the stated profile is checked');
});

test('the security reviewer flags an auditor with admin or maintain access, as it does an employee', () => {
  const root = make();
  people(root);
  importSnapshot(root, { version: 1, org: 'acme', importedAt: 'x', teams: [{ slug: 'ops', members: [1, 2], repos: [{ repo: 'acme/books', permission: 'maintain' }] }] });
  const out = report('security-reviewer', root).join('\n');
  assert.match(out, /ava \(auditor\) has maintain on acme\/books through ops/);
  assert.doesNotMatch(out, /dana \(company_owner\) has/);
});

test('ignoring an item rejects it with a stated reason, so no one has to write one', async () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-ignore-'));
  const w: Where = { root };
  const st = storeAt(w);
  const pack = { name: 'qa', outputs: ['inbox'] as Pack['outputs'], autonomy: { inbox: 'act' } as Pack['autonomy'], runner: 'builtin:x', reportsTo: [] as string[] };
  recordRun(st, pack, { findings: [{ subject: 's', kind: 'k', title: 't', severity: 'info', evidence: [{ source: 'repository', ref: 'a:1' }] }] }, { roles: ['qa'], now: 1 });
  await answerItem(w, st.items()[0]!.id, 'ignore', { now: 2 });
  assert.match(JSON.stringify(storeAt(w).items()[0]), /ignored: nothing to do about it now/);
});
