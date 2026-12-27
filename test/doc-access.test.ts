// Company documents are closed by default; every way in asks the same rules. Staff records live outside the repository, with backups that restore.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { backupBytes, backupState, makeBackup, openBackup, restoreBackup, startBackups, testBackup } from '../src/core/company/backup.ts';
import { endAccess, giveAccess, keepApart, levelOn, readDocAccess } from '../src/core/company/doc-access.ts';
import { documentFile, documentsFor, moveDocuments, openDocument, planMove, saveDocument } from '../src/core/company/documents.ts';
import { companyRecord, staffFolder, useStaffHome } from '../src/core/company/home.ts';
import { employees, PROFILES, resolve, setStatus, type Resolved } from '../src/core/company/people.ts';
import { moveStaff, noteStaff, staffChanges, staffState } from '../src/core/company/staff-store.ts';
import { gather, readAgain } from '../src/core/chat/gather.ts';

const PEOPLE = [['ana', 'company_owner', 'Leadership'], ['fin', 'department_lead', 'Finance'], ['bo', 'employee', 'Finance'], ['eng', 'employee', 'Engineering'], ['sys', 'system_administrator', 'Operations'], ['aud', 'auditor', 'Operations'], ['pro', 'project_owner', 'Engineering']] as const;
function world() {
  const root = mkdtempSync(join(tmpdir(), 'crew-docs-')), home = mkdtempSync(join(tmpdir(), 'crew-docs-home-'));
  const put = (p: string, t: string): void => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), t); };
  put('README.md', '# Start here\nSee [the budget](finance/budget.md).\n');
  put('finance/budget.md', '# Budget\nThe zebra budget is 4000. See [pay](payroll/pay.md) and [start](../README.md).\n');
  put('finance/payroll/pay.md', '# Pay\nThe zebra salary of bo is 100.\n');
  put('policies/leave.md', '# Leave\nTwenty zebra days.\n');
  put('.onecrew/company/employees.json', JSON.stringify({ version: 1, employees: PEOPLE.map(([id, authority, department], i) => ({ id, githubId: i + 1, login: id, email: `${id}@acme.test`, department, position: 'x', status: 'active', authority })) }));
  put('.onecrew/company/github-org.json', JSON.stringify({ version: 1, org: 'acme', importedAt: new Date().toISOString(), teams: [{ slug: 'raters', members: [4], repos: [{ repo: 'acme/os', permission: 'admin' }] }] }));
  put('.onecrew/roles.json', JSON.stringify({ sheet: 'finance/budget.md' }));
  const git = (...a: string[]): string => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  git('init', '-q'); git('remote', 'add', 'origin', 'https://github.com/acme/os.git'); git('add', '-A'); git('commit', '-qm', 'one');
  useStaffHome(root, home);
  return { root, home, git, p: (id: string): Resolved => resolve(root, id)! };
}
const paths = (root: string, p: Resolved): string[] => documentsFor(root, p).map((d) => d.path);

test('with no rule, only the company owner opens a document, on every way in', async () => {
  const { root, home, p } = world();
  for (const [id, authority] of PEOPLE) {
    const owner = authority === 'company_owner';
    assert.equal(paths(root, p(id)).length, owner ? 4 : 0, `${id} lists`);
    if (owner) continue;
    await assert.rejects(openDocument(root, p(id), 'finance/budget.md'), /does not exist, or you may not open it/, id);
    assert.throws(() => documentFile(root, p(id), 'finance/budget.md'), /may not open/);
    assert.throws(() => saveDocument(root, p(id), { path: 'finance/budget.md', text: 'x', hash: 'x' }), /may not open/);
    const g = gather(root, id, 'zebra', { home, server: true });
    assert.doesNotMatch(JSON.stringify(g.evidence.slice(0, g.passages)), /zebra/, `${id} is told nothing by the chat, also with admin on GitHub`);
    assert.equal(readAgain(root, id, 'finance/budget.md:1', { home, server: true }), undefined);
    assert.equal(readAgain(root, id, '.onecrew/company/employees.json:1', { home, server: true }), undefined);
  }
  assert.deepEqual(new Set(PEOPLE.map(([, a]) => a)), new Set(PROFILES), 'every role was tried');
});

test('a rule opens a part for a role, department, team or person, until its last day, and a part kept apart stays closed', async () => {
  const { root, home, p } = world(), ana = p('ana'), day = 86_400_000, now = Date.now();
  giveAccess(root, ana, { path: 'finance', to: 'department:finance', level: 'edit' });
  assert.deepEqual(paths(root, p('bo')), ['finance/budget.md', 'finance/payroll/pay.md']);
  keepApart(root, ana, 'finance/payroll', true);
  assert.deepEqual(paths(root, p('bo')), ['finance/budget.md']);
  const g = gather(root, 'bo', 'zebra budget salary days', { home, server: true });
  assert.match(JSON.stringify(g.evidence.slice(0, g.passages)), /zebra budget/);
  assert.match(JSON.stringify(g.evidence.slice(0, g.passages)), /\/documents\?path=finance%2Fbudget\.md/, 'its source opens here, not on GitHub');
  assert.doesNotMatch(JSON.stringify(g.evidence.slice(0, g.passages)), /salary of bo|Twenty/);
  giveAccess(root, ana, { path: 'finance/payroll', to: 'person:fin', level: 'manage' });
  assert.deepEqual(paths(root, p('fin')).length, 2);
  giveAccess(root, ana, { path: 'policies', to: 'everyone', level: 'view', until: new Date(now + day).toISOString().slice(0, 10) });
  assert.equal(levelOn(readDocAccess(root), p('eng'), 'policies/leave.md'), 'view');
  assert.equal(levelOn(readDocAccess(root), p('eng'), 'policies/leave.md', now + 3 * day), undefined, 'it ended');
  giveAccess(root, ana, { path: 'README.md', to: 'team:raters', level: 'view' });
  assert.ok(paths(root, p('eng')).includes('README.md'));
  assert.ok(!paths(root, p('pro')).includes('README.md'));
  // A manager of a part decides on it and on nothing else.
  giveAccess(root, p('fin'), { path: 'finance/payroll', to: 'person:bo', level: 'view' });
  assert.throws(() => giveAccess(root, p('fin'), { path: 'finance', to: 'person:fin', level: 'manage' }), /may not change who opens finance/);
  assert.throws(() => giveAccess(root, p('fin'), { path: '', to: 'everyone', level: 'view' }), /may not change/);
  assert.throws(() => keepApart(root, p('fin'), 'finance/payroll', false), /may not change/);
  assert.throws(() => giveAccess(root, ana, { path: '../x', to: 'everyone', level: 'view' }), /not a folder or file/);
  assert.throws(() => giveAccess(root, ana, { path: 'finance', to: 'person:nobody', level: 'view' }), /is not a role, department, team or person/);
  endAccess(root, ana, readDocAccess(root).rules.find((r) => r.to === 'department:finance')!.id);
  assert.deepEqual(paths(root, p('bo')).filter((x) => x.startsWith('finance')), ['finance/payroll/pay.md']);
  setStatus(root, 'bo', 'offboarding');
  assert.deepEqual(paths(root, p('bo')), [], 'someone leaving opens nothing');
});

test('a document is changed only by someone who may, never over someone else\'s change, and never through a link', async () => {
  const { root, p } = world(), ana = p('ana');
  giveAccess(root, ana, { path: 'policies', to: 'person:eng', level: 'view' });
  giveAccess(root, ana, { path: 'policies', to: 'person:bo', level: 'edit' });
  const o = await openDocument(root, p('bo'), 'policies/leave.md');
  assert.equal(o.whole, true);
  assert.throws(() => saveDocument(root, p('eng'), { path: 'policies/leave.md', text: 'x', hash: o.hash }), /may read this document and not change it/);
  saveDocument(root, p('bo'), { path: 'policies/leave.md', text: '# Leave\nThirty.\n', hash: o.hash });
  assert.throws(() => saveDocument(root, p('bo'), { path: 'policies/leave.md', text: 'old', hash: o.hash }), /someone changed this document/);
  saveDocument(root, p('bo'), { path: 'policies/new/sick.md', text: 'Rest.\n' });
  assert.throws(() => saveDocument(root, p('bo'), { path: 'policies/../finance/budget.md', text: 'x' }), /not a folder or file/);
  assert.throws(() => saveDocument(root, p('bo'), { path: 'policies/.git/config.md', text: 'x' }), /not a folder or file/);
  try { symlinkSync(join(root, '.onecrew', 'company', 'employees.json'), join(root, 'policies', 'who.md')); } catch { return; /* links need a right on Windows */ }
  assert.throws(() => documentFile(root, p('eng'), 'policies/who.md'), /not there|link to another place/);
});

test('a move is shown first, puts links, settings and rules right, and refuses when something changed since', () => {
  const { root, p } = world(), ana = p('ana');
  giveAccess(root, ana, { path: 'finance/payroll', to: 'person:fin', level: 'view' });
  const plan = planMove(root, ana, { from: 'finance', to: 'restricted/finance' });
  assert.equal(plan.files.length, 2);
  assert.deepEqual([plan.links.sort(), plan.settings, plan.clash], [['README.md', 'finance/budget.md'], ['.onecrew/roles.json'], []]);
  assert.ok(existsSync(join(root, 'finance/budget.md')), 'nothing moved yet');
  assert.throws(() => planMove(root, p('fin'), { from: 'finance', to: 'x' }), /may not move/);
  assert.throws(() => moveDocuments(root, ana, { from: 'finance', to: 'restricted/finance', hash: 'old' }), /changed since you looked/);
  moveDocuments(root, ana, plan);
  assert.match(readFileSync(join(root, 'README.md'), 'utf8'), /\(restricted\/finance\/budget\.md\)/);
  assert.match(readFileSync(join(root, 'restricted/finance/budget.md'), 'utf8'), /\(payroll\/pay\.md\) and \[start\]\(\.\.\/\.\.\/README\.md\)/);
  assert.match(readFileSync(join(root, '.onecrew/roles.json'), 'utf8'), /restricted\/finance\/budget\.md/);
  assert.deepEqual(paths(root, p('fin')), ['restricted/finance/payroll/pay.md']);
});

test('staff records leave the repository, every change is kept, and a backup restores them on another server', () => {
  const { root, home, git } = world();
  assert.deepEqual(staffState(root).files, ['employees.json', 'github-org.json']);
  moveStaff(root, 'ana');
  git('add', '-A');
  assert.doesNotMatch(git('ls-files'), /employees|github-org/);
  assert.equal(employees(root).length, PEOPLE.length, 'read from the store');
  assert.equal(companyRecord(root, 'employees.json'), join(staffFolder(root), 'employees.json'));
  // A list of people pushed to the repository afterwards decides nothing.
  writeFileSync(join(root, '.onecrew/company/employees.json'), JSON.stringify({ version: 1, employees: [] }));
  assert.equal(employees(root).length, PEOPLE.length);
  setStatus(root, 'bo', 'offboarding');
  assert.equal(noteStaff(root, 'ana', 'bo is leaving'), 1);
  assert.equal(noteStaff(root, 'ana', 'nothing new'), 0);
  assert.equal(staffChanges(root)[0]!.what, 'bo is leaving');

  assert.throws(() => makeBackup(root, home), /not switched on/);
  const key = startBackups(home), made = makeBackup(root, home);
  assert.ok(made.files.includes('staff/employees.json') && made.files.includes('staff/history.sqlite'));
  const b = backupBytes(home, made.file);
  assert.doesNotMatch(b.toString('latin1'), /acme|employees/);
  assert.doesNotMatch(readFileSync(join(home, 'backups', 'backups.json'), 'utf8'), new RegExp(key.slice(5)), 'the server cannot open its own backups');
  assert.match(testBackup(home, key), /opens and every part of it is whole: \d files, 7 people/);
  assert.ok(backupState(home).tested);
  assert.throws(() => openBackup(b, startBackups(mkdtempSync(join(tmpdir(), 'k-')))), /does not open this backup/);
  const bad = Buffer.from(b); bad[bad.length - 5]! ^= 1;
  assert.throws(() => openBackup(bad, key), /damaged/);

  const root2 = mkdtempSync(join(tmpdir(), 'crew-docs-2-')), home2 = mkdtempSync(join(tmpdir(), 'crew-docs-home2-'));
  useStaffHome(root2, home2);
  assert.equal(employees(root2).length, 0);
  restoreBackup(root2, home2, b, key);
  assert.equal(employees(root2).find((e) => e.id === 'bo')!.status, 'offboarding');
  assert.equal(staffChanges(root2)[0]!.what, 'bo is leaving');
});
