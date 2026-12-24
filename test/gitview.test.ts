import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { branches, log, status } from '../src/core/git/git.ts';
import { gitRows, gitSectionRows } from '../src/ui/gitview.ts';

const git = (root: string, ...a: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
const text = (rows: { text: string }[]) => rows.map((r) => r.text).join('\n');

test('the Git overview shows the branch, the changes by state and the last commit of a real repository', () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-gitview-'));
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'a.txt'), 'one\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'first commit');
  writeFileSync(join(root, 'a.txt'), 'two\n');
  writeFileSync(join(root, 'b.txt'), 'staged\n');
  git(root, 'add', 'b.txt');
  writeFileSync(join(root, 'c.txt'), 'new\n');
  const out = text(gitRows({ status: status(root), branches: branches(root, null), commits: log(root, 5) }, 100, 40));
  assert.match(out, /main {2}-> {2}no upstream {2}· {2}1 staged · 1 not staged · 1 untracked/);
  assert.match(out, /STATE +FILE +ACTIONS/);
  assert.match(out, /staged · added +b\.txt +view +unstage/);
  assert.match(out, /modified +a\.txt +view +stage/);
  assert.match(out, /untracked +c\.txt +stage/);
  assert.match(out, /Latest commits\n[^\n]*COMMIT +DATE[^\n]*\n +[0-9a-f]{7,8} +\d{4}-\d{2}-\d{2} +t +first commit +show/);
});

test('a clean tree, a missing repository and a narrow, short screen are all drawn without losing the action line', () => {
  const clean = { branch: 'main', detached: false, head: 'abc', upstream: 'origin/main', ahead: 1, behind: 2, staged: [], unstaged: [], untracked: [], conflicted: [], operation: null, stashes: 0, clean: true };
  const rows = gitRows({ status: clean, branches: [], commits: [] }, 30, 6);
  assert.ok(rows.length <= 6);
  assert.match(text(gitRows({ status: clean, branches: [], commits: [] }, 100, 40)), /1 ahead, 2 behind[\s\S]*Working tree clean[\s\S]*No commits yet/i);
  assert.match(text(gitRows(null, 80, 10)), /not a git repository/);
  assert.ok(rows.every((r) => r.text.length <= 30));
});

test('a repository operation in progress and conflicts are put first', () => {
  const s = { branch: 'main', detached: false, head: 'abc', upstream: null, ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [], conflicted: ['x.ts'], operation: 'merge' as const, stashes: 0, clean: false };
  const out = text(gitRows({ status: s, branches: [], commits: [] }, 100, 40));
  assert.ok(out.indexOf('merge is in progress') < out.indexOf('STATE'), 'before the files');
  assert.match(out, /1 in conflict[\s\S]*conflict +x\.ts +view +resolve/);
});

test('the Pull requests tab puts checks, reviews, your issues and what changed in one place (issue 80)', () => {
  const clean = { branch: 'main', detached: false, head: 'abc', upstream: null, ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [], conflicted: [], operation: null, stashes: 0, clean: true };
  const data = {
    status: clean, branches: [], commits: [],
    pulls: [
      { number: 12, title: 'Add board moves', isDraft: false, headRefName: 'feature/a', checks: 'fail', review: 'CHANGES_REQUESTED' },
      { number: 13, title: 'Docs', isDraft: true, headRefName: 'feature/b', checks: 'pass', review: 'APPROVED' },
    ],
    issues: [{ number: 80, title: 'GitHub inside the product' }],
    updates: [{ number: 12, title: 'Add board moves', kind: 'check-failed' as const, text: 'check failed: test', url: '' }],
  };
  const rows = gitSectionRows('pulls', data, 140);
  const out = text(rows);
  assert.match(out, /New since you last looked: 1[\s\S]*#12 +check failed: test +· +Add board moves/);
  assert.match(out, /#12 +open +failing +changes asked +feature\/a +Add board moves/);
  assert.match(out, /#13 +draft +passing +approved/);
  assert.match(out, /Issues assigned to you: 1[\s\S]*#80 +GitHub inside the product/);
  assert.ok(out.indexOf('New since') < out.indexOf('Open pull requests'), 'what changed comes first');

  const commands = rows.flatMap((r) => r.hits ?? []);
  const find = (c: string) => commands.find((h) => h.command === c);
  assert.equal(find('pr checks 12 --failed')?.run, true, 'a failing pull request offers its log, and reading runs at once');
  assert.equal(find('pr checks 13 --failed'), undefined, 'a passing one does not');
  assert.equal(find('pr updates')?.run, true, 'Mark seen runs pr updates');
  for (const write of ['pr review 12 --approve', 'pr comment 12 -m ""', 'issue close 80', 'issue comment 80 -m ""', 'pr create']) {
    assert.ok(find(write), `${write} is offered`);
    assert.notEqual(find(write)!.run, true, `${write} only fills the command line; the command asks before it sends`);
  }

  const first = text(gitSectionRows('pulls', { ...data, updatesFirst: true }, 140));
  assert.match(first, /Where your pull requests stand: 1/);
  assert.match(text(gitRows(data, 140, 40)), /Open pull requests: 2 +· +1 failing checks +· +1 new since you last looked +· +1 issue\(s\) assigned to you/);
  assert.match(text(gitSectionRows('pulls', { ...data, issues: null, updates: null }, 140)), /Your issues: not shown/);
});
