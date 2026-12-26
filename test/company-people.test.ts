import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { approve, propose } from '../src/core/company/decisions.ts';
import { addEmployee, employeeByContact, importSnapshot, setContact, resolve, setStatus, verified, type OrgSnapshot } from '../src/core/company/people.ts';
import { companyCommand } from '../src/core/company/cli.ts';
import { discover, links } from '../src/core/company/repos.ts';
import { addUnit, tree } from '../src/core/company/scopes.ts';

const org = (teams: OrgSnapshot['teams']): OrgSnapshot => ({ version: 1, org: 'acme', importedAt: '2026-12-11', logins: { dana: 101, lee: 102 }, teams });
const base = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'crew-people-'));
  addEmployee(root, { id: 'dana', githubId: 101, login: 'dana', email: 'dana@acme.test', department: 'finance', position: 'CFO', authority: 'company_owner' });
  addEmployee(root, { id: 'lee', githubId: 102, login: 'lee', email: 'lee@acme.test', department: 'engineering', position: 'Engineer', authority: 'employee', manager: 'dana' });
  return root;
};

test('a GitHub login resolves to department, authority and effective repository access', () => {
  const root = base();
  importSnapshot(root, org([{ slug: 'eng', members: [102], repos: [{ repo: 'acme/app', permission: 'write' }, { repo: 'acme/docs', permission: 'read' }] }, { slug: 'docs', members: [102], repos: [{ repo: 'acme/docs', permission: 'maintain' }] }]));
  const r = resolve(root, 'lee')!;
  assert.equal(r.department, 'engineering');
  assert.equal(r.authority, 'employee');
  assert.deepEqual(r.repos, { 'acme/app': 'write', 'acme/docs': 'maintain' });
  assert.deepEqual(r.teams, ['eng', 'docs']);
});

test('a team membership change changes access with no code change; a renamed login still resolves by id', () => {
  const root = base();
  importSnapshot(root, org([{ slug: 'eng', members: [102], repos: [{ repo: 'acme/app', permission: 'write' }] }]));
  assert.deepEqual(resolve(root, 'lee')!.repos, { 'acme/app': 'write' });
  importSnapshot(root, org([{ slug: 'eng', members: [], repos: [{ repo: 'acme/app', permission: 'write' }] }]));
  assert.deepEqual(resolve(root, 'lee')!.repos, {});
  importSnapshot(root, { ...org([]), logins: { 'lee-renamed': 102 } });
  assert.equal(resolve(root, 'lee-renamed')!.employee.id, 'lee');
  assert.equal(resolve(root, 102)!.employee.id, 'lee');
});

test('no verified identity is refused: unknown, offboarded, missing and no registry', () => {
  const root = base();
  assert.throws(() => verified(root, 'stranger'), /not an active employee/);
  assert.throws(() => verified(root, undefined), /say who you are/);
  setStatus(root, 'lee', 'offboarded');
  assert.throws(() => verified(root, 'lee'), /not an active employee/);
  assert.throws(() => verified(mkdtempSync(join(tmpdir(), 'crew-people-')), 'dana'), /no employee registry/);
});

test('a decision approval takes its authority from the registry, not from the caller', () => {
  const root = base();
  const d = propose(root, { title: 'Raise', action: 'compensation', by: { id: 'planner', kind: 'agent' } });
  assert.throws(() => approve(root, d.id, { id: 'lee', kind: 'human', authority: 'company_owner' }, 'self-declared'), /approved by company_owner; lee is employee/);
  assert.throws(() => approve(root, d.id, { id: 'nobody', kind: 'human', authority: 'company_owner' }, 'x'), /not an active employee/);
  assert.equal(approve(root, d.id, { id: 'dana', kind: 'human' }, 'ok').approval!.authority, 'company_owner');
});

test('the CLI adds, shows and validates people', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-people-'));
  const out: string[] = [];
  const run = (a: string[]): number => companyCommand(['people', ...a], root, (t) => out.push(t));
  assert.equal(run(['add', 'sam', '--github-id', '7', '--login', 'sam', '--email', 'sam@acme.test', '--department', 'ops', '--position', 'Ops', '--authority', 'god']), 1);
  assert.match(out.join('\n'), /not an authority profile/);
  assert.equal(run(['add', 'sam', '--github-id', '7', '--login', 'sam', '--email', 'sam@acme.test', '--department', 'ops', '--position', 'Ops', '--authority', 'department_lead']), 0);
  out.length = 0;
  assert.equal(run(['show', 'sam']), 0);
  assert.match(out.join('\n'), /sam: Ops, ops, department_lead/);
  assert.equal(run(['add', 'sam2', '--github-id', '7', '--login', 'x', '--email', 'a@b.co', '--department', 'o', '--position', 'p', '--authority', 'employee']), 1);
});

test('with a registry, a change to who can reach what is refused without an active employee behind it', () => {
  const root = base();
  const out: string[] = [];
  const run = (a: string[]): number => companyCommand(a, root, (t) => out.push(t));
  const file = join(root, 'org.json');
  writeFileSync(file, JSON.stringify(org([{ slug: 'eng', members: [102], repos: [{ repo: 'acme/app', permission: 'admin' }] }])));
  discover(root, 'acme', { list: () => [{ id: 1, fullName: 'acme/app', private: true }] });
  addUnit(root, 'department', 'engineering', { name: 'Engineering' });
  addUnit(root, 'product', 'portal', { parent: 'engineering' });
  const refused = (a: string[]): void => { out.length = 0; assert.equal(run(a), 1, a.join(' ')); assert.match(out.join('\n'), /refused: /); };

  refused(['people', 'import', file]);
  refused(['people', 'import', file, '--as', 'stranger']);
  assert.deepEqual(resolve(root, 'lee')!.repos, {}, 'a refused import changes no access');
  refused(['repos', 'connect', 'acme/app', '--to', 'department:engineering', '--yes', '--as', 'stranger']);
  assert.deepEqual(links(root), []);
  refused(['scope', 'answer', 'acme/app', 'portal', '--as', 'stranger']);
  assert.deepEqual(tree(root).answers, {});
  setStatus(root, 'dana', 'offboarded');
  refused(['people', 'import', file, '--as', 'dana']);

  assert.equal(run(['people', 'import', file, '--as', 'lee']), 0);
  assert.deepEqual(resolve(root, 'lee')!.repos, { 'acme/app': 'admin' });
  assert.equal(run(['repos', 'connect', 'acme/app', '--to', 'department:engineering', '--yes', '--as', 'lee']), 0);
  assert.equal(links(root)[0]!.confirmedBy, 'lee');
  assert.equal(run(['scope', 'answer', 'acme/app', 'portal', '--as', 'lee']), 0);
});

test('before the first person is added, an org snapshot imports with no one to check against', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-people-'));
  const file = join(root, 'org.json');
  writeFileSync(file, JSON.stringify(org([])));
  assert.equal(companyCommand(['people', 'import', file], root, () => {}), 0);
});

test('a person\'s chat ids are checked, belong to one person, and are set by those who run sign-in', () => {
  const root = base();
  const out: string[] = [];
  const run = (...a: string[]): number => companyCommand(['people', 'contact', ...a], root, (t) => out.push(t));
  assert.equal(run('lee', '--slack', 'U012AB3CD', '--as', 'lee'), 1);
  assert.match(out.pop()!, /set by a company_owner or system_administrator/);
  assert.equal(run('lee', '--slack', 'U012AB3CD', '--telegram', '777001', '--as', 'dana'), 0);
  assert.equal(employeeByContact(root, 'slack', 'U012AB3CD')?.id, 'lee');
  assert.equal(employeeByContact(root, 'slack', ''), undefined);
  assert.throws(() => setContact(root, 'dana', { telegram: '777001' }), /belongs to lee/);
  assert.throws(() => setContact(root, 'dana', { slack: '@dana' }), /not a Slack member id/);
  assert.throws(() => setContact(root, 'dana', { whatsapp: '9800000000' }), /country code/);
  assert.equal(run('lee', '--slack', 'none', '--as', 'dana'), 0);
  assert.equal(employeeByContact(root, 'slack', 'U012AB3CD'), undefined);
  setStatus(root, 'lee', 'offboarded');
  assert.equal(employeeByContact(root, 'telegram', '777001'), undefined, 'someone who left answers for nobody');
});
