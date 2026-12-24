// One list: tasks.md, the work map and GitHub stay in step; a change on both sides is reported, never overwritten.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addItem, doneItem, startItem } from '../src/core/work/ops.ts';
import { WorkStore } from '../src/core/work/store.ts';
import { findTaskLists, linkIssue, linkPull, moveTaskLists, publishTask, syncGithubBoth, syncTasksFile, unsent } from '../src/core/work/tasks.ts';

const who = { session: 'one', agent: 'human' };
const fresh = () => { const root = mkdtempSync(join(tmpdir(), 'crew-tasks-')); const store = new WorkStore(root); return { root, store, file: join(store.dir, 'tasks.md') }; };
const edit = (file: string, from: string, to: string) => writeFileSync(file, readFileSync(file, 'utf8').replace(from, to));

test('a line written by hand becomes a numbered task, and each side follows the other', () => {
  const { store, file } = fresh();
  mkdirSync(store.dir);
  writeFileSync(file, '# Tasks\n\nNotes stay.\n- [ ] Fix login\n');
  assert.equal(syncTasksFile(store, who).added, 1);
  assert.match(readFileSync(file, 'utf8'), /Notes stay\.\n- \[ \] Fix login \(W-1\)/);
  addItem(store, who, { title: 'Add search' });
  syncTasksFile(store, who);
  assert.match(readFileSync(file, 'utf8'), /- \[ \] Add search \(W-2\)/);
  edit(file, '[ ] Fix login', '[x] Fix the login');
  syncTasksFile(store, who);
  const one = store.load().items['W-1']!;
  assert.deepEqual([one.title, one.status, one.evidence?.checks], ['Fix the login', 'done', 'skipped']);
  doneItem(store, who, 'W-2', { checks: 'pass', summary: 'ok' });
  syncTasksFile(store, who);
  assert.match(readFileSync(file, 'utf8'), /- \[x\] Add search \(W-2\)/);
});

test('a title changed on both sides is reported and left', () => {
  const { store, file } = fresh();
  addItem(store, who, { title: 'Old' });
  syncTasksFile(store, who);
  edit(file, 'Old', 'From the file');
  store.mutate('one', null, (q) => { q.items['W-1']!.title = 'From the map'; });
  assert.match(syncTasksFile(store, who).conflicts.join(), /W-1.*From the file.*From the map/);
  assert.match(readFileSync(file, 'utf8'), /From the file/);
  assert.equal(store.load().items['W-1']!.title, 'From the map');
});

test('GitHub follows what changed here, and only once writing was agreed', () => {
  const { store } = fresh();
  const issue = { key: 'github:o/r#7', number: 7, title: 'Seven', priority: 2, labels: [], deps: [] };
  const calls: string[][] = [];
  const exec = (args: string[]) => { calls.push(args); return ''; };
  syncGithubBoth(store, who, 'o/r', [issue], [], exec, true);
  doneItem(store, who, 'gh-7', { checks: 'pass', summary: 'ok' });
  assert.equal(syncGithubBoth(store, who, 'o/r', [issue], [], exec, false).sent, 0);
  assert.equal(calls.length, 0);
  assert.equal(store.load().items['gh-7']!.status, 'done', 'an open issue does not undo work finished here');
  assert.equal(syncGithubBoth(store, who, 'o/r', [issue], [], exec, true).sent, 1);
  assert.deepEqual(calls[0], ['issue', 'close', '7', '-R', 'o/r', '--reason', 'completed']);
  // Closed on both now; reopened there comes back here.
  syncGithubBoth(store, who, 'o/r', [issue], [], exec, true);
  assert.equal(store.load().items['gh-7']!.status, 'todo');
});

test('a local task takes the number of the issue made for it', () => {
  const { store, file } = fresh();
  addItem(store, who, { title: 'Local' });
  syncTasksFile(store, who);
  assert.equal(unsent(store.load()).length, 1);
  assert.equal(publishTask(store, who, 'o/r', 'W-1', () => 'https://github.com/o/r/issues/12\n'), 'gh-12');
  assert.match(readFileSync(file, 'utf8'), /Local \(#12\)/);
  assert.deepEqual(store.load().order, ['gh-12']);
  assert.equal(unsent(store.load()).length, 0);
});

test('lists kept elsewhere are found by name and moved, leaving the rest of the file', () => {
  const { root, file } = fresh();
  mkdirSync(join(root, 'docs'));
  mkdirSync(join(root, '.github'));
  writeFileSync(join(root, 'TODO.md'), '# Plans\n- [ ] One\n- [x] Two\n');
  writeFileSync(join(root, 'docs', 'guide.md'), '- [ ] a checklist inside a guide\n');
  writeFileSync(join(root, '.github', 'tasks.md'), '- [ ] template\n');
  assert.deepEqual(findTaskLists(root, '.todo'), [{ path: 'TODO.md', count: 2 }]);
  assert.equal(moveTaskLists(root, '.todo', ['TODO.md']), 2);
  assert.match(readFileSync(file, 'utf8'), /- \[ \] One\n- \[x\] Two/);
  assert.match(readFileSync(join(root, 'TODO.md'), 'utf8'), /^# Plans\n\nTasks are kept in `\.todo\/tasks\.md`\.\n$/);
});

test('a held task stays held however long it is quiet', () => {
  const { store } = fresh();
  addItem(store, who, { title: 'Held' });
  startItem(store, who, 'W-1', { now: 0 });
  assert.throws(() => startItem(store, { session: 'two', agent: 'human' }, 'W-1'), /held by/);
  assert.equal(startItem(store, { session: 'two', agent: 'human' }, 'W-1', { take: true }).claim?.session, 'two');
});

test('a task list named in capitals is the task list, and no second one is made', () => {
  const { store } = fresh();
  mkdirSync(store.dir);
  writeFileSync(join(store.dir, 'TASKS.md'), '# Tasks\n\n- [ ] Fix login\n');
  assert.equal(syncTasksFile(store, who).added, 1);
  assert.deepEqual(readdirSync(store.dir).filter((f) => /^tasks\.md$/i.test(f)), ['TASKS.md'], 'one file');
  assert.match(readFileSync(join(store.dir, 'TASKS.md'), 'utf8'), /- \[ \] Fix login \(W-1\)/);
});

test('a task kept here is linked to an issue that already exists, without making a second one (issue 80)', () => {
  const { store, file } = fresh();
  mkdirSync(store.dir);
  addItem(store, who, { title: 'Fix login' });
  addItem(store, who, { title: 'After login' });
  store.mutate(who.session, null, (q) => { q.items['W-2']!.dependsOn = ['W-1']; });
  syncTasksFile(store, who);
  const calls: string[][] = [];
  const exec = (args: string[]) => {
    calls.push(args);
    if (args[0] === 'issue' && args[2] === '12') return JSON.stringify({ number: 12, title: 'Login fails on Safari', url: 'https://github.com/o/r/issues/12', state: 'OPEN' });
    if (args[0] === 'issue' && args[2] === '40') return JSON.stringify({ number: 40, title: 'Closed one', url: 'https://github.com/o/r/issues/40', state: 'CLOSED' });
    throw new Error('GraphQL: Could not resolve to an issue');
  };
  const r = linkIssue(store, who, 'o/r', 'w-1', 12, exec);
  assert.deepEqual(r, { id: 'gh-12', title: 'Login fails on Safari', renamed: true });
  const q = store.load();
  assert.equal(q.items['W-1'], undefined);
  assert.deepEqual([q.items['gh-12']!.source, q.items['gh-12']!.key, q.items['gh-12']!.ref], ['github', 'github:o/r#12', 'https://github.com/o/r/issues/12']);
  assert.deepEqual(q.items['W-2']!.dependsOn, ['gh-12'], 'what waited on the task now waits on the issue');
  assert.match(readFileSync(file, 'utf8'), /\(#12\)/);
  assert.ok(!calls.some((c) => c[1] === 'create'), 'no issue was made');

  assert.throws(() => linkIssue(store, who, 'o/r', 'gh-12', 13, exec), /already issue #12/);
  addItem(store, who, { title: 'Same as 12' });
  assert.throws(() => linkIssue(store, who, 'o/r', 'W-3', 12, exec), /already in the work map as gh-12/);
  assert.throws(() => linkIssue(store, who, 'o/r', 'W-3', 99, exec), /could not read issue #99/);
  assert.equal(store.load().items['W-3']!.source, 'manual', 'a failed link changes nothing');
  linkIssue(store, who, 'o/r', 'W-3', 40, exec);
  assert.equal(store.load().items['gh-40']!.status, 'done', 'a closed issue makes the task done');
});

test('a task records the pull request that does it, and the branch comes with it (issue 80)', () => {
  const { store } = fresh();
  addItem(store, who, { title: 'Fix login' });
  const exec = (args: string[]) => {
    if (args[0] === 'pr' && args[2] === '7') return JSON.stringify({ number: 7, url: 'https://github.com/o/r/pull/7', headRefName: 'fix/login' });
    throw new Error('no pull requests found');
  };
  const item = linkPull(store, who, 'o/r', 'W-1', 7, exec);
  assert.deepEqual([item.pull, item.branch], [{ number: 7, url: 'https://github.com/o/r/pull/7' }, 'fix/login']);
  assert.throws(() => linkPull(store, who, 'o/r', 'W-1', 8, exec), /could not read pull request #8/);
  assert.equal(linkPull(store, who, 'o/r', 'W-1', null, exec).pull, undefined);
  assert.equal(store.load().items['W-1']!.branch, 'fix/login', 'the branch stays when the link is removed');
  assert.equal(store.journal(5).at(-1)?.kind, 'link');
});
