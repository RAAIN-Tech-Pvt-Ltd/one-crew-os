// What changed on the person's pull requests since they last looked, from recorded GitHub answers.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { prUpdates, seenFile } from '../src/core/git/updates.ts';

/** A GitHub that answers the two list calls from whatever the test sets, and records them. */
function fakeGitHub() {
  const state = { mine: [] as unknown[], review: [] as unknown[] };
  const calls: string[][] = [];
  const gh = (args: string[]): string => {
    calls.push(args);
    if (args[0] !== 'pr' || args[1] !== 'list') throw new Error(`unexpected gh call: ${args.join(' ')}`);
    if (args.includes('--author')) return JSON.stringify(state.mine);
    if (args.includes('review-requested:@me')) return JSON.stringify(state.review);
    throw new Error(`unexpected list: ${args.join(' ')}`);
  };
  return { gh, state, calls };
}

const pr = (number: number, extra: Record<string, unknown> = {}) => ({
  number, title: `Change ${number}`, url: `https://github.com/o/r/pull/${number}`, latestReviews: [], statusCheckRollup: [], comments: [], ...extra,
});

function inRoot(run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'onecrew-updates-'));
  const home = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = join(root, 'home');
  try { run(root); } finally {
    if (home === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = home;
    rmSync(root, { recursive: true, force: true });
  }
}

test('the first look says where things stand, and a second look with nothing new says so', () => inRoot((root) => {
  const gh = fakeGitHub();
  gh.state.mine = [pr(12, { latestReviews: [{ author: { login: 'priya' }, state: 'APPROVED', submittedAt: '2026-12-18T07:00:00Z' }] })];
  gh.state.review = [pr(40)];
  const first = prUpdates(gh.gh, root, 'ramesh', { now: '2026-12-18T07:10:00Z' });
  assert.equal(first.first, true);
  assert.deepEqual(first.updates.map((u) => [u.number, u.kind, u.text]), [[12, 'review', 'priya approved it'], [40, 'review-requested', 'waits for your review']]);
  assert.ok(existsSync(seenFile(root)));
  assert.ok(seenFile(root).startsWith(join(root, 'home')), 'kept on this machine, not in the repository');

  const again = prUpdates(gh.gh, root, 'ramesh');
  assert.equal(again.first, false);
  assert.equal(again.since, '2026-12-18T07:10:00Z');
  assert.deepEqual(again.updates, []);
}));

test('a new review, a failed check, all checks passing and new comments each show once', () => inRoot((root) => {
  const gh = fakeGitHub();
  gh.state.mine = [pr(12, { statusCheckRollup: [{ name: 'test', status: 'IN_PROGRESS' }], comments: [{ author: { login: 'priya' }, createdAt: '2026-12-18T06:00:00Z' }] })];
  prUpdates(gh.gh, root, 'ramesh');

  gh.state.mine = [pr(12, {
    latestReviews: [{ author: { login: 'priya' }, state: 'CHANGES_REQUESTED', submittedAt: '2026-12-18T08:00:00Z' }],
    statusCheckRollup: [{ name: 'test', conclusion: 'FAILURE' }, { name: 'lint', conclusion: 'SUCCESS' }],
    comments: [
      { author: { login: 'priya' }, createdAt: '2026-12-18T06:00:00Z' },
      { author: { login: 'priya' }, createdAt: '2026-12-18T08:01:00Z' },
      { author: { login: 'dev' }, createdAt: '2026-12-18T08:02:00Z' },
      { author: { login: 'ramesh' }, createdAt: '2026-12-18T08:03:00Z' },
    ],
  })];
  const next = prUpdates(gh.gh, root, 'ramesh');
  assert.deepEqual(next.updates.map((u) => u.text), ['priya asked for changes', 'check failed: test', '2 new comments from priya, dev']);

  assert.deepEqual(prUpdates(gh.gh, root, 'ramesh').updates, [], 'the same state is not news twice');

  gh.state.mine = [pr(12, {
    latestReviews: [{ author: { login: 'priya' }, state: 'CHANGES_REQUESTED', submittedAt: '2026-12-18T08:00:00Z' }],
    statusCheckRollup: [{ name: 'test', conclusion: 'SUCCESS' }, { name: 'lint', conclusion: 'SUCCESS' }],
  })];
  assert.deepEqual(prUpdates(gh.gh, root, 'ramesh').updates.map((u) => [u.kind, u.text]), [['checks-passed', 'all 2 checks passed']]);
}));

test('the person\'s own review is not news, and a pull request that left the lists is reported once', () => inRoot((root) => {
  const gh = fakeGitHub();
  gh.state.review = [pr(40)];
  gh.state.mine = [pr(12)];
  prUpdates(gh.gh, root, 'ramesh');

  gh.state.review = [];
  gh.state.mine = [pr(12, { latestReviews: [{ author: { login: 'ramesh' }, state: 'COMMENTED', submittedAt: '2026-12-18T09:00:00Z' }] })];
  const next = prUpdates(gh.gh, root, 'ramesh');
  assert.deepEqual(next.updates.map((u) => [u.number, u.kind, u.text]), [[40, 'closed', 'no longer waits for your review']]);
  assert.deepEqual(prUpdates(gh.gh, root, 'ramesh').updates, []);
}));

test('peek shows what is new without marking it seen, and nothing is ever written to GitHub', () => inRoot((root) => {
  const gh = fakeGitHub();
  gh.state.mine = [pr(12)];
  prUpdates(gh.gh, root, 'ramesh');
  gh.state.mine = [pr(12, { statusCheckRollup: [{ name: 'test', conclusion: 'FAILURE' }] })];
  assert.equal(prUpdates(gh.gh, root, 'ramesh', { peek: true }).updates.length, 1);
  assert.equal(prUpdates(gh.gh, root, 'ramesh', { peek: true }).updates.length, 1, 'still new after a peek');
  assert.equal(prUpdates(gh.gh, root, 'ramesh').updates.length, 1);
  assert.equal(prUpdates(gh.gh, root, 'ramesh').updates.length, 0);
  assert.ok(gh.calls.every((c) => c[0] === 'pr' && c[1] === 'list'), 'only reads');
}));
