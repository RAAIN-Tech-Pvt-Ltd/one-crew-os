import test from 'node:test';
import assert from 'node:assert/strict';
import { chosen, drawListing, keysNow, type Choice, type Listing } from '../src/ui/listing.ts';
import { changesListing, peopleListing, projectsListing, pullsListing, settingsListing, spendingListing, tasksListing } from '../src/ui/listings.ts';
import type { GitData } from '../src/ui/gitview.ts';
import type { StatusView } from '../src/core/protocol.ts';

const at = (more: Partial<Choice> = {}): Choice => ({ at: 0, find: '', back: 0, ...more });
const text = (l: Listing, c: Choice, w: number, h: number): string[] => drawListing(l, c, w, h).rows.map((r) => r.text);
const work = tasksListing([
  { id: 'W-1', title: 'Fix the login loop', status: 'in-progress', priority: 0 },
  { id: 'W-2', title: 'Add a receipt', status: 'todo', priority: 1 },
  { id: 'W-3', title: 'Tidy settings', status: 'todo' },
  { id: 'W-4', title: 'New mail service', status: 'blocked' },
]);

test('a wide screen shows the chosen one beside the list, a narrow one under it', () => {
  const wide = text(work, at({ id: 'W-2' }), 100, 20), narrow = text(work, at({ id: 'W-2' }), 60, 20);
  assert.ok(wide.some((l) => l.includes('▌ W-2') && l.includes('│')), 'the marked row and the detail share the screen');
  const line = narrow.findIndex((l) => l.startsWith('────'));
  assert.ok(line > 0 && narrow.slice(line).some((l) => l.includes('W-2  Add a receipt')), narrow.join('\n'));
  for (const [rows, w] of [[wide, 100], [narrow, 60]] as const) { assert.equal(rows.length, 20); assert.ok(rows.every((l) => l.length <= w)); }
});

test('tasks stand as now, next and waiting, and the next one can be started from anywhere', () => {
  assert.deepEqual(work.groups.map((g) => [g.title, g.items.length]), [['NOW', 1], ['NEXT', 2], ['WAITING', 1], ['DONE', 0]]);
  assert.equal(keysNow(work, at({ id: 'W-1' })).find((a) => a.label === 'start the next task')?.command, 'work start W-2');
});

test('Enter is the first action of the chosen one, and each key means one thing', () => {
  const keys = keysNow(work, at({ id: 'W-2' }));
  assert.equal(keys[0]!.command, 'work start W-2');
  assert.equal(new Set(keys.map((k) => k.key)).size, keys.length);
  assert.match(text(work, at({ id: 'W-2' }), 120, 20).at(-1)!, /^Enter start {3}Alt\+T move to top/);
});

test('typing after a slash shows only what matches, and says when nothing does', () => {
  assert.equal(chosen(work, at({ find: 'mail' })).item?.id, 'W-4');
  assert.ok(text(work, at({ find: 'nothing like it' }), 100, 12).some((l) => l.includes('Nothing here matches')));
});

test('when the chosen one goes, the one that took its place is chosen', () => {
  assert.equal(chosen(work, at({ id: 'gone', at: 1 })).item?.id, 'W-2');
  assert.equal(chosen(work, at({ id: 'gone', at: 99 })).item?.id, 'W-4');
});

test('a click on a row chooses it and a click on a key runs or fills its command', () => {
  const { rows } = drawListing(work, at(), 100, 20);
  assert.equal(rows.find((r) => r.text.includes('W-3'))!.hits[0]!.command, 'pick:W-3');
  assert.equal(rows.at(-1)!.hits.find((h) => h.command === 'work add ""')!.run, undefined, 'it waits in the box to be finished');
});

test('an empty screen says what it is for and offers one thing to do', () => {
  const rows = text(projectsListing({ projects: [], entries: [] } as unknown as StatusView, new Map()), at(), 100, 12);
  assert.ok(rows.join(' ').includes('Your apps and services'));
  assert.equal(rows.at(-1), 'Enter find projects');
});

test('failed projects come first, and stopping one waits to be confirmed', () => {
  const p = (name: string) => ({ name, dirName: name, dir: name, kind: 'scripts', reload: false, gitChanged: 0 });
  const e = (name: string, state: string, exitCode: number | null) => ({ name, state, exitCode, startedAt: 0, childPid: 1, pid: 1, tail: [], answers: [] });
  const l = projectsListing({ projects: [p('web'), p('api')], entries: [e('web', 'running', null), e('api', 'exited', 1)] } as unknown as StatusView, new Map());
  assert.equal(chosen(l, at()).item?.id, 'api');
  const stop = l.groups[1]!.items[0]!.actions.find((a) => a.label === 'stop')!;
  assert.equal(stop.command, 'stop web');
  assert.equal(stop.run, undefined);
});

test('changed files show their change, and one that is both staged and changed is two rows', () => {
  const status = { branch: 'main', detached: false, head: 'a', upstream: 'origin/main', ahead: 2, behind: 0, staged: [{ path: 'a.ts', code: 'M' }], unstaged: [{ path: 'a.ts', code: 'M' }], untracked: [], conflicted: [], operation: null, stashes: 0, clean: false };
  const l = changesListing({ status, branches: [], commits: [] } as unknown as GitData, (_p, kind) => (kind === 'staged' ? ['@@ -1 +1 @@', '-old', '+new'] : undefined));
  assert.deepEqual(l.groups.flatMap((g) => g.items).map((i) => i.id), ['staged:a.ts', 'changed:a.ts']);
  assert.ok(drawListing(l, at({ id: 'staged:a.ts' }), 110, 12).rows.some((r) => r.segs.some((s) => s.t === '+new' && s.c === 'green')));
  assert.match(l.top.t, /2 to push, 0 to pull/);
});

test('pull requests to fix come before the others', () => {
  const pulls = [{ number: 2, title: 'Fine', isDraft: false, headRefName: 'b', checks: 'pass' }, { number: 1, title: 'Broken', isDraft: false, headRefName: 'a', checks: 'fail' }];
  assert.equal(chosen(pullsListing({ pulls } as unknown as GitData), at()).item?.id, '#1');
});

test('people are listed under their department, and a department with nobody is named', () => {
  const person = { id: 'ana', githubId: 1, login: 'ana', email: 'ana@example.com', department: 'sales', position: 'Lead', status: 'active', authority: 'employee' } as const;
  const l = peopleListing([person], [{ id: 'sales', name: 'Sales', lead: 'ana', recorded: true, people: [{ id: 'ana', login: 'ana', position: 'Lead', status: 'active' }], products: [] }, { id: 'legal', name: 'Legal', recorded: true, people: [], products: [] }]);
  assert.match(l.groups[0]!.title, /SALES · led by ana/);
  assert.match(l.top.t, /nobody in Legal/);
});

test('a setting shows what it does and what it is, and changing one waits in the box', () => {
  const l = settingsListing({ graceMs: 5000, startOptions: { web: '--port 3000' } });
  const grace = l.groups[0]!.items.find((i) => i.id === 'graceMs')!;
  assert.deepEqual([grace.side, grace.actions[0]!.command, grace.actions[0]!.run], ['5000', 'config set graceMs 5000', undefined]);
  assert.ok(l.groups[0]!.items.every((i) => i.detail[0]!.t.length > 20), 'each says what it does');
  assert.equal(l.groups[1]!.items[0]!.id, 'startOptions.web');
});

test('an assistant that used its budget is red and says it waits for next month', () => {
  const spend = [{ role: 'cfo', month: '2026-12', spent: 5, budget: 5, runs: 2, ok: 1, failed: 1, refused: 0 }, { role: 'cpo', month: '2026-12', spent: 0, budget: 5, runs: 0, ok: 0, failed: 0, refused: 0 }];
  const l = spendingListing(spend, [{ at: 0, role: 'cfo', trigger: 'schedule', outcome: 'failed', reason: 'no sheet', findings: 0, spent: 1 }], (r) => r.toUpperCase());
  assert.deepEqual(l.groups.map((x) => x.items.length), [1, 1]);
  const cfo = l.groups[0]!.items[0]!;
  assert.equal(cfo.c, 'red');
  assert.ok(cfo.detail.some((d) => d.t.includes('no sheet')));
});
