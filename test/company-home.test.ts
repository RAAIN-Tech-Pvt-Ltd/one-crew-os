// A company's records are kept in the company's repository, whichever product they are read or changed from.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const base = mkdtempSync(join(tmpdir(), 'company-home-'));
process.env.ONECREW_HOME = join(base, 'home');

const { companyCommand } = await import('../src/core/company/cli.ts');
const { addEmployee, employees } = await import('../src/core/company/people.ts');
const { companyDatabase, companyHome, moveToCompany, recordsState } = await import('../src/core/company/home.ts');
const { objectives, addObjective } = await import('../src/core/company/objectives.ts');
const { withRecords } = await import('../src/core/company/records.ts');
const { savePlan } = await import('../src/core/storage/plan.ts');
const { DEFAULTS } = await import('../src/core/storage/plan.ts');
const { readSettings, writeSettings } = await import('../src/core/roles/pack.ts');
const { workspacePaths } = await import('../src/core/paths.ts');
const { writeJsonAtomic } = await import('../src/core/state.ts');
const { companyPagesApi } = await import('../src/web/company-pages.ts');

let n = 0;
const folder = (name: string): string => { const d = join(base, `${++n}`, name); mkdirSync(d, { recursive: true }); return d; };
const names = (root: string, business: string | null): void => writeJsonAtomic(workspacePaths(root).config, { companions: { business } });
const person = (root: string, id: string, github: number): void => { addEmployee(root, { id, githubId: github, login: id, email: `${id}@acme.test`, department: 'eng', position: 'x', authority: 'company_owner' }); };
const files = (d: string): string[] => (existsSync(d) ? readdirSync(d, { recursive: true }).map(String).sort() : []);

test('two products of one company share its records, and neither product holds any', () => {
  const os = folder('acme-os'), shop = folder('shop'), till = folder('till');
  names(shop, os); names(till, os);
  person(shop, 'dana', 1);
  addObjective(till, { title: 'Ten customers', rank: 1 });
  savePlan(shop, { version: 1, mode: 'solo', choices: DEFAULTS.solo });
  assert.deepEqual(readSettings(shop).objectives, ['Ten customers'], 'the assistants read the one record');
  writeSettings(shop, { connections: ['ci'], enabled: ['qa'], objectives: ['Open source'], finance: { file: 'x.csv', monthBudget: 9 } });

  assert.deepEqual([employees(till).map((e) => e.id), objectives(shop).filter((o) => o.status === 'active').map((o) => o.title)], [['dana'], ['Open source']]);
  assert.deepEqual([readSettings(till).objectives, readSettings(till).finance?.monthBudget, readSettings(till).enabled], [['Open source'], 9, []], 'the goals and the budget are shared; which assistants run is each product\'s own');
  assert.deepEqual(files(join(shop, '.onecrew')), ['roles.json']);
  assert.doesNotMatch(readFileSync(join(shop, '.onecrew', 'roles.json'), 'utf8'), /Open source|monthBudget/);
  assert.deepEqual(files(join(till, '.onecrew')), []);
  assert.ok(existsSync(join(os, '.onecrew', 'storage-plan.json')));
  assert.equal(companyDatabase(shop), companyDatabase(till));
});

test('without a company repository of its own, a workspace keeps the records itself', () => {
  const root = folder('solo'), within = join(root, 'business');
  mkdirSync(within);
  assert.equal(companyHome(root), root);
  names(root, within);
  assert.equal(companyHome(root), root, 'a folder of the same repository is not a company repository');
  const gone = join(base, 'not-cloned');
  names(root, gone);
  person(root, 'dana', 1);
  assert.equal(recordsState(root).missing, gone);
  assert.ok(!existsSync(gone), 'a repository that is not here is never made up');
  assert.throws(() => moveToCompany(root), /not on this computer/);
});

test('the command and the page move what is still in the product', async () => {
  const os = folder('acme-os'), shop = folder('shop'), out: string[] = [];
  const cli = (...a: string[]): number => { out.length = 0; return companyCommand(['records', ...a], shop, (t) => out.push(t)); };
  person(shop, 'dana', 1);
  mkdirSync(join(shop, '.onecrew', 'company', 'rules'), { recursive: true });
  writeFileSync(join(shop, '.onecrew', 'company', 'rules', 'company.json'), '{}');
  writeFileSync(join(shop, '.onecrew', 'board.json'), '{}');
  withRecords(shop, 'leave', (s) => s.put('leave', 'l1', { days: 2 }));
  names(shop, os);

  assert.deepEqual(employees(shop).map((e) => e.id), ['dana'], 'nothing disappears before the move');
  assert.equal(cli(), 0);
  assert.match(out.join('\n'), /employees\.json[\s\S]*rules\/company\.json[\s\S]*hours, leave[\s\S]*move --yes/);
  assert.equal(cli('move'), 0);
  assert.ok(existsSync(join(shop, '.onecrew', 'company', 'employees.json')), 'without --yes nothing moves');

  const page = companyPagesApi(shop), move = page.actions['company-records-move']!;
  assert.equal(move.confirm, true);
  assert.equal(((await page.endpoints['company-records']!(new URLSearchParams())) as { left: string[] }).left.length, 2);
  assert.match(((await move.run({})) as { said: string }).said, /Moved 2 files and the hours, leave and workflow runs/);
  assert.deepEqual(files(join(shop, '.onecrew')), ['board.json'], 'what is the product\'s own stays');
  assert.deepEqual([employees(shop).map((e) => e.id), withRecords(shop, 'leave', (s) => s.get('leave', 'l1'))], [['dana'], { days: 2 }]);
  assert.equal(cli('move', '--yes'), 0);
  assert.match(out[0]!, /Nothing was left/);
});

test('two versions of a record are never joined: nothing moves until a person keeps one', () => {
  const os = folder('acme-os'), shop = folder('shop');
  person(shop, 'dana', 1); addObjective(shop, { title: 'Ten customers', rank: 1 });
  person(os, 'sam', 2);
  names(shop, os);
  assert.deepEqual(recordsState(shop).differ, ['.onecrew/company/employees.json']);
  assert.throws(() => moveToCompany(shop), /employees\.json with other content/);
  assert.ok(!existsSync(join(os, '.onecrew', 'company', 'objectives.json')) && existsSync(join(shop, '.onecrew', 'company', 'objectives.json')));
  assert.equal(dirname(companyDatabase(shop)), join(process.env.ONECREW_HOME!, 'records'));
});
