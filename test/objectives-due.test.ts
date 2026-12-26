import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { companyCommand } from '../src/core/company/cli.ts';
import { addObjective, objectiveProblems, objectives, updateObjective } from '../src/core/company/objectives.ts';
import { addEmployee } from '../src/core/company/people.ts';
import { report } from '../src/core/company/roles.ts';
import { callRepo } from '../src/core/repo/api.ts';
import { runRepo, type RepoIO } from '../src/core/repo/commands.ts';
import { readSettings, writeSettings } from '../src/core/roles/pack.ts';
import { READERS } from '../src/core/roles/builtin.ts';
import { stripAnsi } from '../src/ui/ansi.ts';
import { isOverdue } from '../src/core/work/model.ts';
import { addItem, doneItem, setDue } from '../src/core/work/ops.ts';
import { WorkStore } from '../src/core/work/store.ts';
import { makeRepo } from './helpers.ts';

const who = { session: 's1', agent: 'test' };
const day = (s: string): number => Date.parse(`${s}T12:00:00Z`);
const root = (): string => mkdtempSync(join(tmpdir(), 'crew-obj-'));

test('a due date is a real day, and an item is overdue only while open and after that day', () => {
  const store = new WorkStore(root());
  assert.throws(() => addItem(store, who, { title: 'x', due: '2026-02-30' }), /YYYY-MM-DD/);
  assert.throws(() => addItem(store, who, { title: 'x', due: 'tomorrow' }), /YYYY-MM-DD/);
  const a = addItem(store, who, { title: 'Ship the invoice page', due: '2026-12-10' });
  assert.equal(a.due, '2026-12-10');
  assert.equal(isOverdue(a, day('2026-12-10')), false, 'not overdue on the due day itself');
  assert.equal(isOverdue(a, day('2026-12-11')), true);
  assert.equal(setDue(store, who, a.id, null).due, undefined);
  assert.equal(setDue(store, who, a.id, '2026-12-01').due, '2026-12-01');
  assert.ok(store.journal(50).some((e) => e.kind === 'due' && e.item === a.id), 'the change is journaled');
  doneItem(store, who, a.id, { checks: 'skipped', summary: 'test' }, 'test');
  assert.equal(isOverdue(store.load().items[a.id]!, day('2026-12-20')), false, 'a done item is never overdue');
});

test('the project manager and the project coordinator report work past its due date', () => {
  const r = root();
  const store = new WorkStore(r);
  addItem(store, who, { title: 'Late one', due: '2020-01-01', priority: 1 });
  addItem(store, who, { title: 'Future one', due: '2999-01-01' });
  const out = READERS['project-manager']!({ root: r, settings: { connections: [], enabled: [] }, api: { call: () => ({}) }, now: day('2026-12-13') });
  const overdue = out.findings.filter((f) => f.kind === 'overdue');
  assert.equal(overdue.length, 1);
  assert.match(overdue[0]!.title, /Late one is past its due date/);
  assert.equal(overdue[0]!.severity, 'high');
  assert.match(report('project-coordinator', r).join('\n'), /Overdue: open after its due day\n {2}- W-1 Late one \(due 2020-01-01\)/);
});

test('work add --due and work due through the commands', async () => {
  const r = makeRepo({ 'package.json': '{"name":"d"}' });
  const run = async (...args: string[]): Promise<string> => {
    const lines: string[] = [];
    const io: RepoIO = { call: <T>(m: string, p?: unknown) => callRepo(r.root, m, p) as Promise<T>, out: (t) => lines.push(t), json: false, cwd: r.root, who: { session: 's', agent: 'human' }, ask: null };
    await runRepo(args, io);
    return stripAnsi(lines.join('\n'));
  };
  assert.match(await run('work', 'add', 'Pay the hosting bill', '--due', '2020-05-01'), /added W-1: Pay the hosting bill \(due 2020-05-01\)/);
  assert.match(await run('work', 'list'), /W-1 .*due 2020-05-01, overdue/);
  assert.match(await run('work', 'due', 'W-1', 'none'), /W-1 has no due date/);
  assert.doesNotMatch(await run('work', 'list'), /due/);
  await assert.rejects(run('work', 'due', 'W-1', '13/01/2027'), /YYYY-MM-DD/);
});

test('the chief of staff reports objectives that share a rank, are past due or have no owner', () => {
  const r = root();
  addEmployee(r, { id: 'dana', githubId: 1, login: 'dana', email: 'd@a.test', department: 'ops', position: 'COO', authority: 'company_owner' });
  addObjective(r, { title: 'Launch the pilot', rank: 1, owner: 'dana', due: '2020-01-01' });
  const b = addObjective(r, { title: 'Hire two engineers', rank: 1 });
  addObjective(r, { title: 'Cut hosting cost', rank: 2, owner: 'ghost' });
  const text = report('chief-of-staff', r).join('\n');
  assert.match(text, /Conflicting priorities[^\n]*\n {2}- rank 1 is held by O-1 Launch the pilot and O-2 Hire two engineers/);
  assert.match(text, /past their due day\n {2}- O-1 Launch the pilot \(due 2020-01-01, owner dana\)/);
  assert.match(text, /no owner\n {2}- O-2 Hire two engineers \(rank 1\)\n {2}- O-3 Cut hosting cost: owner ghost is not an active employee/);

  updateObjective(r, b.id, { rank: 3, owner: 'dana' });
  const after = objectiveProblems(r, ['dana']);
  assert.deepEqual(after.conflicts, [], 'a new rank ends the conflict');
  updateObjective(r, 'O-1', { status: 'done' });
  assert.deepEqual(objectiveProblems(r, ['dana']).overdue, [], 'a done objective is not past due');
  assert.throws(() => updateObjective(r, 'O-1', { status: 'dropped' }), /already done/);
  assert.throws(() => addObjective(r, { title: 'x', rank: 0 }), /rank/);
  assert.throws(() => addObjective(r, { title: 'x', rank: 1, due: '2026-13-01' }), /YYYY-MM-DD/);
});

test('company objective commands write the record and list it in rank order', () => {
  const r = root();
  const lines: string[] = [];
  const out = (t: string): void => { lines.push(t); };
  assert.equal(companyCommand(['objective', 'add', 'Second thing', '--rank', '2'], r, out), 0);
  assert.equal(companyCommand(['objective', 'add', 'First thing', '--rank', '1', '--owner', 'dana', '--due', '2027-03-31'], r, out), 0);
  assert.equal(companyCommand(['objective', 'add', 'No rank'], r, out), 2);
  lines.length = 0;
  assert.equal(companyCommand(['objective', 'list'], r, out), 0);
  assert.match(lines[0]!, /^O-2 +active +rank 1 +First thing {2}owner dana {2}due 2027-03-31$/);
  assert.match(lines[1]!, /^O-1 .*Second thing {2}no owner$/);
  assert.equal(companyCommand(['objective', 'drop', 'O-1'], r, out), 0);
  assert.equal(companyCommand(['objective', 'due', 'O-2', 'none'], r, out), 0);
  const saved = JSON.parse(readFileSync(join(r, '.onecrew', 'company', 'objectives.json'), 'utf8')) as { objectives: { id: string; status: string; due?: string }[] };
  assert.equal(saved.objectives.find((o) => o.id === 'O-1')!.status, 'dropped');
  assert.equal(saved.objectives.find((o) => o.id === 'O-2')!.due, undefined);
});

test('the assistants and the objectives record are one list: a change on either side is seen on the other', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-one-list-'));
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  // A list that an earlier version kept in the settings counts, and the next save moves it.
  writeFileSync(join(root, '.onecrew', 'roles.json'), JSON.stringify({ connections: [], enabled: [], objectives: ['Win ten customers', 'Ship the export'] }));
  assert.deepEqual(readSettings(root).objectives, ['Win ten customers', 'Ship the export']);
  writeSettings(root, readSettings(root));
  assert.ok(!readFileSync(join(root, '.onecrew', 'roles.json'), 'utf8').includes('objectives'));
  assert.deepEqual(objectives(root).map((o) => [o.id, o.rank]), [['O-1', 1], ['O-2', 2]]);
  updateObjective(root, 'O-2', { owner: 'maya' });
  writeSettings(root, { ...readSettings(root), objectives: ['Ship the export', 'Halve the bill'] });
  assert.deepEqual(objectives(root).map((o) => [o.id, o.status, o.owner]), [['O-2', 'active', 'maya'], ['O-3', 'active', undefined], ['O-1', 'dropped', undefined]]);
  updateObjective(root, 'O-3', { status: 'done' });
  assert.deepEqual(readSettings(root).objectives, ['Ship the export']);
});
