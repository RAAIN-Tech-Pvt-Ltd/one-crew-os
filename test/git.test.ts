import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import * as g from '../src/core/git/git.ts';
import * as gh from '../src/core/git/github.ts';
import type { Gh } from '../src/core/git/github.ts';
import { defaultOptions } from '../src/core/standards/options.ts';
import { makeRepo } from './helpers.ts';

test('parseStatusV2 reads branch, upstream, staged, unstaged, renamed, untracked and conflicted entries', () => {
  const text = [
    '# branch.oid 1234567890abcdef', '# branch.head feat/x', '# branch.upstream origin/feat/x', '# branch.ab +2 -1',
    '1 M. N... 100644 100644 100644 aaa bbb src/a.ts', '1 .M N... 100644 100644 100644 aaa bbb src/b file.ts',
    '2 R. N... 100644 100644 100644 aaa bbb R100 src/new.ts', 'src/old.ts',
    'u UU N... 100644 100644 100644 100644 aaa bbb ccc src/c.ts', '? notes.md', '',
  ].join('\0');
  const s = g.parseStatusV2(text);
  assert.equal(s.branch, 'feat/x');
  assert.equal(s.upstream, 'origin/feat/x');
  assert.deepEqual([s.ahead, s.behind], [2, 1]);
  assert.deepEqual(s.staged.map((f) => f.path), ['src/a.ts', 'src/new.ts']);
  assert.equal(s.staged[1]?.from, 'src/old.ts');
  assert.deepEqual(s.unstaged.map((f) => f.path), ['src/b file.ts']);
  assert.deepEqual(s.conflicted, ['src/c.ts']);
  assert.deepEqual(s.untracked, ['notes.md']);
  assert.equal(s.clean, false);
});

test('conflict hunks are parsed (with and without a base section) and resolved per hunk or per file', () => {
  const text = 'top\n<<<<<<< HEAD\nours 1\n=======\ntheirs 1\n>>>>>>> feat\nmiddle\n<<<<<<< HEAD\nours 2\n||||||| base\nbase 2\n=======\ntheirs 2\n>>>>>>> feat\nend\n';
  const hunks = g.parseConflicts(text);
  assert.equal(hunks.length, 2);
  assert.deepEqual(hunks[0]?.ours, ['ours 1']);
  assert.deepEqual(hunks[1]?.base, ['base 2']);
  assert.equal(hunks[1]?.theirsLabel, 'feat');
  const one = g.resolveText(text, 'theirs', 1);
  assert.equal(one.remaining, 1);
  assert.match(one.text, /theirs 2/);
  assert.doesNotMatch(one.text, /base 2/);
  assert.equal(g.resolveText(text, 'both').text, 'top\nours 1\ntheirs 1\nmiddle\nours 2\ntheirs 2\nend\n');
  assert.equal(g.parseConflicts('<<<<<<< HEAD\nno end\n').length, 0, 'an unterminated marker is not a hunk');
});

test('commits refuse the base branch, agent signatures, secrets and failing checks; branches and pushes work', async () => {
  const r = makeRepo();
  const o = { ...defaultOptions('demo'), forbidAgentSignatures: true };
  r.write('a.txt', 'one\n');
  g.stage(r.root, ['a.txt']);
  await assert.rejects(g.commit(r.root, o, { message: 'feat: a' }), /base branch main/);
  g.createBranch(r.root, o, 'feat/a');
  await assert.rejects(g.commit(r.root, o, { message: 'feat: a\n\nCo-Authored-By: Claude <noreply@anthropic.com>' }), /agent signature/);
  await assert.rejects(g.commit(r.root, o, { message: `feat: key ghp_${'a'.repeat(36)}` }), /GitHub token/);
  r.write('.env', 'X=1\n');
  g.stage(r.root, ['.env']);
  await assert.rejects(g.commit(r.root, o, { message: 'feat: env' }), /checks fail[\s\S]*protect\.paths/);
  g.unstage(r.root, ['.env']);
  const c = await g.commit(r.root, o, { message: 'feat: a' });
  assert.equal(c.branch, 'feat/a');
  assert.ok(c.checks?.ok);
  assert.equal(g.status(r.root).staged.length, 0);
  assert.ok(readFileSync(join(r.root, '.env'), 'utf8'), 'unstage keeps the file');

  const p = await g.push(r.root, o);
  assert.equal(p.branch, 'feat/a');
  assert.equal(g.status(r.root).upstream, 'origin/feat/a');
  assert.throws(() => g.deleteBranch(r.root, o, 'feat/a'), /checked out/);
});

test('switching, pulling and deleting follow the safety rules', async () => {
  const r = makeRepo();
  const o = defaultOptions('demo');
  g.createBranch(r.root, o, 'feat/b');
  r.write('b.txt', 'b\n');
  g.stage(r.root, ['b.txt']);
  await g.commit(r.root, o, { message: 'feat: b', noCheck: true });
  r.write('README.md', '# changed\n');
  assert.throws(() => g.switchBranch(r.root, 'main'), /uncommitted changes/);
  assert.throws(() => g.pull(r.root), /uncommitted|upstream/);
  const sw = g.switchBranch(r.root, 'main', { stash: true });
  assert.equal(sw.stashed, true);
  assert.equal(g.status(r.root).branch, 'main');
  assert.throws(() => g.deleteBranch(r.root, o, 'feat/b'), /not merged/);
  await assert.rejects(g.push(r.root, o), /base branch main/);
  assert.match(g.stash(r.root, 'list'), /crew: switching/);
  assert.throws(() => g.stash(r.root, 'drop'), /--yes/);
  assert.equal(g.pull(r.root), 'Already up to date.');
  assert.throws(() => g.createBranch(r.root, o, 'bad..name'), /not a usable branch name/);
});

test('a merge conflict is listed, shown, resolved per hunk, and the merge continues', async () => {
  const r = makeRepo({ 'f.txt': 'a\nshared\nz\n' });
  const o = defaultOptions('demo');
  g.createBranch(r.root, o, 'feat/c');
  r.write('f.txt', 'a\ntheirs\nz\n');
  g.stage(r.root, ['f.txt']);
  await g.commit(r.root, o, { message: 'feat: theirs', noCheck: true });
  g.switchBranch(r.root, 'main');
  r.write('f.txt', 'a\nours\nz\n');
  g.stage(r.root, ['f.txt']);
  await g.commit(r.root, o, { message: 'feat: ours', noCheck: true, toBase: true });
  assert.throws(() => r.run('merge', 'feat/c'));
  const s = g.status(r.root);
  assert.equal(s.operation, 'merge');
  assert.deepEqual(g.conflicts(r.root), [{ file: 'f.txt', hunks: 1 }]);
  assert.deepEqual(g.showConflict(r.root, 'f.txt')[0]?.theirs, ['theirs']);
  await assert.rejects(g.commit(r.root, o, { message: 'x', toBase: true }), /resolve the conflicts/);
  assert.throws(() => g.abortOperation(r.root, false), /--yes/);
  const res = g.resolveConflict(r.root, 'f.txt', 'both', 0);
  assert.deepEqual(res, { remaining: 0, staged: true });
  assert.equal(readFileSync(join(r.root, 'f.txt'), 'utf8'), 'a\nours\ntheirs\nz\n');
  g.continueOperation(r.root);
  assert.equal(g.status(r.root).operation, null);
  g.deleteBranch(r.root, o, 'feat/c');
  assert.ok(!g.branches(r.root, o).some((b) => b.name === 'feat/c'), 'a merged branch can be deleted');
});

test('the commit draft and the pull request draft come from the diff, the commits and the change record', async () => {
  const r = makeRepo();
  const o = defaultOptions('demo');
  g.createBranch(r.root, o, 'docs/guide');
  r.write('docs/guide.md', '# Guide\n');
  g.stage(r.root, ['.']);
  assert.match(g.draftMessage(r.root).message, /^docs\(docs\): <what this change does/);
  await g.commit(r.root, o, { message: 'docs: add the guide', noCheck: true });
  let d = gh.draftPr(r.root, o);
  assert.equal(d.title, 'docs: add the guide');
  assert.equal(d.source, 'commits');
  assert.match(d.body, /## Not verified/);
  r.write('.changes/2026-11-27-guide.md', '# Add a user guide\n\n## Problem\n\nNo guide.\n');
  g.stage(r.root, ['.']);
  await g.commit(r.root, o, { message: 'docs: change record', noCheck: true });
  d = gh.draftPr(r.root, o);
  assert.equal(d.title, 'Add a user guide');
  assert.equal(d.source, 'change record');
  assert.match(d.body, /## Problem[\s\S]*## Evidence/);
  assert.match(gh.draftRelease(r.root).notes, /Add a user guide/);
});

test('every GitHub write needs confirmation, and merging refuses failing checks', () => {
  const r = makeRepo();
  const o = { ...defaultOptions('demo'), forbidAgentSignatures: true };
  const calls: string[][] = [];
  const fake: Gh = (args) => {
    calls.push(args);
    if (args[0] === 'pr' && args[1] === 'checks') return JSON.stringify([{ name: 'test', state: 'FAILURE', bucket: 'fail' }]);
    return 'https://github.com/o/r/pull/1';
  };
  assert.throws(() => gh.prReady(fake, '1'), /--yes/);
  assert.throws(() => gh.prMerge(fake, '1', 'squash'), /--yes/);
  assert.throws(() => gh.prMerge(fake, '1', 'squash', true), /checks fail/);
  assert.throws(() => gh.issueCreate(fake, o, { title: 'x', yes: false }), /--yes/);
  assert.throws(() => gh.issueCreate(fake, o, { title: 'x', body: '🤖 Generated with [Claude Code]', yes: true }), /agent signature/);
  assert.throws(() => gh.prCreate(r.root, fake, o, { yes: true }), /base branch|not pushed/);
  assert.ok(!calls.some((c) => c[1] === 'merge' || c[1] === 'create'), 'nothing was written');
});

test('comments, reviews, closing, reopening, labels and assignees each need confirmation, and nothing is written without it (issue 80)', () => {
  const o = { ...defaultOptions('demo'), forbidAgentSignatures: true };
  const calls: { args: string[]; input?: string }[] = [];
  const fake: Gh = (args, input) => {
    calls.push({ args, ...(input === undefined ? {} : { input }) });
    if (args[0] === 'label' && args[1] === 'list') return JSON.stringify([{ name: 'bug' }, { name: 'Needs Design' }]);
    return '';
  };
  assert.throws(() => gh.comment(fake, o, 'issue', '12', 'looks good'), /--yes/);
  assert.throws(() => gh.prReview(fake, o, '7', 'approve', ''), /--yes/);
  assert.throws(() => gh.issueState(fake, '12', 'completed'), /--yes/);
  assert.throws(() => gh.issueState(fake, '12', 'open'), /--yes/);
  assert.throws(() => gh.issueLabel(fake, '12', 'add', 'bug'), /--yes/);
  assert.throws(() => gh.issueAssign(fake, '12', 'add', '@me'), /--yes/);
  assert.throws(() => gh.rerunFailed(fake, '99'), /--yes/);
  assert.equal(calls.length, 0, 'nothing was sent without --yes');

  // Text is checked like a pull request's: no agent signature, no secret, and asking for changes says why.
  assert.throws(() => gh.comment(fake, o, 'pr', '7', 'done\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)', true), /agent signature/);
  assert.throws(() => gh.comment(fake, o, 'issue', '12', `token ghp_${'a'.repeat(36)}`, true), /nothing was sent/);
  assert.throws(() => gh.prReview(fake, o, '7', 'changes', '', true), /needs the reason/);
  assert.throws(() => gh.comment(fake, o, 'issue', 'main; rm', 'hi', true), /needs a number/);
  assert.equal(calls.length, 0);

  assert.equal(gh.comment(fake, o, 'issue', '#12', 'looks good', true), 'commented');
  assert.deepEqual(calls.at(-1), { args: ['issue', 'comment', '12', '--body-file', '-'], input: 'looks good' });
  assert.equal(gh.prReview(fake, o, '7', 'approve', '', true), 'approved');
  assert.deepEqual(calls.at(-1)?.args, ['pr', 'review', '7', '--approve']);
  gh.prReview(fake, o, '7', 'changes', 'the test is missing', true);
  assert.deepEqual(calls.at(-1), { args: ['pr', 'review', '7', '--request-changes', '--body-file', '-'], input: 'the test is missing' });
  gh.issueState(fake, '12', 'not planned', true);
  assert.deepEqual(calls.at(-1)?.args, ['issue', 'close', '12', '--reason', 'not planned']);
  gh.issueState(fake, '12', 'open', true);
  assert.deepEqual(calls.at(-1)?.args, ['issue', 'reopen', '12']);
  gh.issueAssign(fake, '12', 'remove', 'octocat', true);
  assert.deepEqual(calls.at(-1)?.args, ['issue', 'edit', '12', '--remove-assignee', 'octocat']);
  assert.throws(() => gh.issueAssign(fake, '12', 'add', 'two words', true), /not a GitHub login/);
});

test('a label is added only when the repository already has it, and none is ever made (issue 80)', () => {
  const calls: string[][] = [];
  const fake: Gh = (args) => {
    calls.push(args);
    return args[0] === 'label' ? JSON.stringify([{ name: 'bug' }, { name: 'Needs Design' }]) : '';
  };
  gh.issueLabel(fake, '12', 'add', 'needs design', true);
  assert.deepEqual(calls.at(-1), ['issue', 'edit', '12', '--add-label', 'Needs Design'], 'the existing label, with its own spelling');
  assert.throws(() => gh.issueLabel(fake, '12', 'add', 'qa-ready', true), /no label 'qa-ready'.*none was made/);
  assert.ok(!calls.some((c) => c[0] === 'label' && c[1] === 'create'), 'no label was created');
  assert.ok(!calls.some((c) => c.includes('qa-ready')), 'the missing label was not sent');
});

test('the pull request and issue lists filter to mine, review-requested, drafts, assigned and mentioning me (issue 80)', () => {
  const calls: string[][] = [];
  const fake: Gh = (args) => { calls.push(args); return '[]'; };
  gh.prList(fake, 'open', 'mine'); gh.prList(fake, 'open', 'review'); gh.prList(fake, 'open', 'draft');
  gh.issueList(fake, 'open', 'assigned'); gh.issueList(fake, 'all', 'mentions');
  assert.ok(calls[0]!.join(' ').includes('--author @me'));
  assert.ok(calls[1]!.join(' ').includes('--search review-requested:@me'));
  assert.ok(calls[2]!.includes('--draft'));
  assert.ok(calls[3]!.join(' ').includes('--assignee @me'));
  assert.ok(calls[4]!.join(' ').includes('--state all --mention @me'));
});

test('each pull request in the list carries its checks as one state and its review decision (issue 80)', () => {
  const fake: Gh = () => JSON.stringify([
    { number: 1, title: 'a', state: 'OPEN', isDraft: false, headRefName: 'x', url: 'u', reviewDecision: 'APPROVED', statusCheckRollup: [{ name: 'test', conclusion: 'FAILURE' }] },
    { number: 2, title: 'b', state: 'OPEN', isDraft: true, headRefName: 'y', url: 'u', reviewDecision: null, statusCheckRollup: [] },
  ]);
  const list = gh.prList(fake);
  assert.deepEqual(list.map((p) => [p.number, p.checks, p.review]), [[1, 'fail', 'APPROVED'], [2, 'none', '']]);
  assert.ok(!('statusCheckRollup' in list[0]!), 'the raw rollup is not passed on');
});

test('an issue is shown with its last comments, marked untrusted (issue 80)', () => {
  const fake: Gh = () => JSON.stringify({
    number: 5, title: 'Broken', state: 'OPEN', url: 'u', labels: [], assignees: [], body: 'b',
    comments: Array.from({ length: 12 }, (_, i) => ({ author: { login: `p${i}` }, createdAt: '2026-12-18T00:00:00Z', body: `c${i}` })),
  });
  const v = gh.issueView(fake, '5') as { comments: gh.IssueComment[]; untrusted: boolean };
  assert.equal(v.untrusted, true);
  assert.equal(v.comments.length, 10);
  assert.deepEqual(v.comments[0], { author: 'p2', at: '2026-12-18T00:00:00Z', body: 'c2' });
});

test('a failed check shows its run and the tail of its failing log, with secrets left out (issue 80)', () => {
  const fake: Gh = (args) => {
    if (args[0] === 'pr' && args[1] === 'checks') return JSON.stringify([
      { name: 'test', state: 'FAILURE', bucket: 'fail', link: 'https://github.com/o/r/actions/runs/42/job/1' },
      { name: 'lint', state: 'FAILURE', bucket: 'fail', link: 'https://github.com/o/r/actions/runs/42/job/2' },
      { name: 'build', state: 'SUCCESS', bucket: 'pass', link: 'https://github.com/o/r/actions/runs/43/job/3' },
    ]);
    if (args[0] === 'run' && args.includes('--json')) return JSON.stringify({ databaseId: 42, name: 'CI', url: 'https://github.com/o/r/actions/runs/42' });
    if (args[0] === 'run' && args.includes('--log-failed')) return ['line 1', `export TOKEN=ghp_${'b'.repeat(36)}`, 'Error: expected 2, got 3'].join('\n');
    return '';
  };
  const f = gh.failedRuns(fake, '7');
  assert.equal(f.length, 1, 'one run for two failed jobs in it');
  assert.equal(f[0]!.id, 42);
  assert.deepEqual(f[0]!.log, ['line 1', '[a line that looked like a secret was left out]', 'Error: expected 2, got 3']);
});

test('compare says what a branch has that the base branch lacks, and the unmerged branches leave the base out (issue 80)', async () => {
  const r = makeRepo();
  const o = defaultOptions('demo');
  const base = g.status(r.root).branch;
  g.createBranch(r.root, o, 'feature/a');
  r.write('a.txt', 'a\n');
  g.stage(r.root, ['.']);
  await g.commit(r.root, o, { message: 'feat: add a', noCheck: true });
  const c = g.compare(r.root, o, 'feature/a', base);
  assert.equal(c.ahead, 1);
  assert.equal(c.behind, 0);
  assert.deepEqual(c.commits.map((x) => x.subject), ['feat: add a']);
  assert.deepEqual(c.files, ['a.txt']);
  assert.throws(() => g.compare(r.root, o, 'nope', base), /no branch 'nope'/);
  const list = g.branches(r.root, o);
  assert.equal(list.find((b) => b.name === base)?.base, true);
  assert.equal(list.find((b) => b.name === 'feature/a')?.base, undefined);
});
