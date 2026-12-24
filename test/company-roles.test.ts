import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { approve, importHistorical, propose } from '../src/core/company/decisions.ts';
import { addEmployee, importSnapshot, setStatus } from '../src/core/company/people.ts';
import { discover } from '../src/core/company/repos.ts';
import { ROLES, report } from '../src/core/company/roles.ts';

const snapshotOf = (root: string): string => { const d = join(root, '.onecrew', 'company'); return readdirSync(d).sort().map((n) => `${n}\n${readFileSync(join(d, n), 'utf8')}`).join('\n'); };

function company(): string {
  const root = mkdtempSync(join(tmpdir(), 'crew-roles-'));
  mkdirSync(join(root, '.docs'));
  writeFileSync(join(root, '.docs', 'a.md'), '# Leave policy\n');
  writeFileSync(join(root, '.docs', 'b.md'), '# Leave Policy\n');
  addEmployee(root, { id: 'dana', githubId: 1, login: 'dana', email: 'd@a.test', department: 'ops', position: 'COO', authority: 'company_owner' });
  addEmployee(root, { id: 'lee', githubId: 2, login: 'lee', email: 'l@a.test', department: 'eng', position: 'Eng', authority: 'employee' });
  addEmployee(root, { id: 'old', githubId: 3, login: 'old', email: 'o@a.test', department: 'eng', position: 'Eng', authority: 'employee', manager: 'dana' });
  setStatus(root, 'old', 'offboarded');
  importSnapshot(root, { version: 1, org: 'acme', importedAt: 'x', teams: [{ slug: 'eng', members: [2, 3, 9], repos: [{ repo: 'acme/app', permission: 'admin' }] }] });
  discover(root, 'acme', { list: () => [{ id: 11, fullName: 'acme/app', private: true }] });
  propose(root, { title: 'Pricing', action: 'budget', by: { id: 'lee', kind: 'human' } });
  importHistorical(root, [{ title: 'Pricing', source: 'minutes.md' }], { id: 'bot', kind: 'agent' });
  const d = propose(root, { title: 'Leave', action: 'policy', artifact: '.docs/a.md', by: { id: 'bot', kind: 'agent' } });
  approve(root, d.id, { id: 'dana', kind: 'human' }, 'ok');
  writeFileSync(join(root, '.docs', 'a.md'), '# Leave policy\nchanged\n');
  return root;
}

test('the reports find what they are for', () => {
  const root = company();
  const text = (r: (typeof ROLES)[number]): string => report(r, root).join('\n');
  assert.match(text('chief-of-staff'), /Decisions waiting for a person[\s\S]*Pricing/);
  assert.match(text('chief-of-staff'), /Approvals that went stale[\s\S]*Leave/);
  assert.match(text('chief-of-staff'), /no manager[\s\S]*lee/);
  assert.match(text('knowledge-curator'), /never approved[\s\S]*Pricing/);
  assert.match(text('knowledge-curator'), /same title[\s\S]*D-0001, D-0002/);
  assert.match(text('knowledge-curator'), /same top heading[\s\S]*\.docs\/a\.md and \.docs\/b\.md/);
  assert.match(text('decision-analyst'), /D-0003 Leave: stale, approved by dana \(company_owner\)/);
  assert.match(text('security-reviewer'), /lee \(employee\) has admin on acme\/app through eng/);
  assert.match(text('security-reviewer'), /old is offboarded and still in team eng/);
  assert.match(text('security-reviewer'), /GitHub user 9 is in team eng but is not an employee/);
  assert.match(text('project-coordinator'), /No work map/);
});

test('no role writes: the company records are byte-for-byte the same after every report', () => {
  const root = company();
  const before = snapshotOf(root);
  for (const r of ROLES) report(r, root);
  assert.equal(snapshotOf(root), before);
});

test('a secret pasted into the company records is reported without being shown', () => {
  const root = company();
  const key = ['ghp', '_', 'a'.repeat(36)].join('');
  writeFileSync(join(root, '.onecrew', 'company', 'notes.json'), JSON.stringify({ t: key }));
  const out = report('security-reviewer', root).join('\n');
  assert.match(out, /notes\.json: looks like/);
  assert.ok(!out.includes(key));
});
