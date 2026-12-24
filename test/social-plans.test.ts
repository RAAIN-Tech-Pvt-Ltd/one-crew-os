/** Post plans and the draft jobs they create, on a fixed clock (#382). */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDue, planFrom, type PlanInput } from '../src/core/social/plans.ts';
import { SocialStore } from '../src/core/social/store.ts';

const at = (text: string): number => new Date(`${text.replace(' ', 'T')}:00`).getTime();
const DAY = 24 * 3_600_000;
const due = (store: SocialStore, now: number): string[] => createDue(store, now).map((p) => p.id);
function setup(input: Partial<PlanInput>, now: number) {
  const root = mkdtempSync(join(tmpdir(), 'social-')), home = mkdtempSync(join(tmpdir(), 'social-home-'));
  const store = new SocialStore(root, home);
  const plan = store.addPlan(planFrom(root, { topic: 'The new export', sources: [], accounts: ['x:acme'], at: 'weekly mon 09:00', ...input }, now));
  return { root, home, store, plan };
}

test('a one-time plan makes its draft job when its lead time begins, once', (t) => {
  const s = setup({ at: 'once 2027-01-10 09:00' }, at('2027-01-01 08:00'));
  t.after(() => s.store.close());
  assert.equal(s.plan.leadMinutes, 24 * 60);
  assert.deepEqual(due(s.store, at('2027-01-09 08:59')), []);
  assert.deepEqual(due(s.store, at('2027-01-09 09:00')), ['P-1']);
  assert.deepEqual(due(s.store, at('2027-01-09 09:15')), []);
  assert.deepEqual(due(s.store, at('2027-01-10 09:15')), []);
  const post = s.store.post('P-1');
  assert.deepEqual([post.state, post.slot, post.accounts], ['drafting', at('2027-01-10 09:00'), ['x:acme']]);
});

test('a weekly plan makes one draft job a week, and none while it is paused', (t) => {
  const start = at('2027-01-01 08:00');
  const s = setup({ at: 'weekly mon 09:00' }, start);
  t.after(() => s.store.close());
  const week = (from: number): number => { let n = 0; for (let now = from; now < from + 7 * DAY; now += 15 * 60_000) n += due(s.store, now).length; return n; };
  assert.equal(week(start), 1);
  assert.equal(week(start + 7 * DAY), 1);
  s.store.changePlan(s.plan.id, (p) => ({ ...p, paused: true }));
  assert.equal(week(start + 14 * DAY), 0);
  s.store.changePlan(s.plan.id, ({ paused: _, ...p }) => p);
  assert.equal(week(start + 21 * DAY), 1);
  assert.deepEqual(s.store.posts().map((p) => new Date(p.slot).getDay()), [1, 1, 1]);
});

test('a lead longer than the series drafts each slot in it once', (t) => {
  const s = setup({ at: 'daily 09:00', leadMinutes: 3 * 24 * 60 }, at('2027-01-01 10:00'));
  t.after(() => s.store.close());
  assert.equal(due(s.store, at('2027-01-01 10:00')).length, 3);
  assert.equal(due(s.store, at('2027-01-01 10:15')).length, 0);
  assert.equal(due(s.store, at('2027-01-02 09:00')).length, 1);
});

test('two ticks at once make one post for a slot', (t) => {
  const s = setup({ at: 'once 2027-01-10 09:00' }, at('2027-01-01 08:00'));
  const other = new SocialStore(s.root, s.home);
  t.after(() => { s.store.close(); other.close(); });
  const now = at('2027-01-09 12:00');
  const made = [s.store.addPost(s.plan, at('2027-01-10 09:00'), now), other.addPost(s.plan, at('2027-01-10 09:00'), now)];
  assert.equal(made.filter(Boolean).length, 1);
});

test('a plan that cannot work is refused with the reason', () => {
  const now = at('2027-01-01 08:00');
  const bad = (over: Partial<PlanInput>, why: RegExp) => assert.throws(() => planFrom('/nowhere', { topic: 'T', sources: [], accounts: ['x:acme'], at: 'daily 09:00', ...over }, now), why);
  bad({ topic: ' ' }, /what the posts are about/);
  bad({ accounts: ['myspace:acme'] }, /not an account/);
  bad({ accounts: [] }, /at least one account/);
  bad({ at: 'hourly' }, /at most daily/);
  bad({ at: 'once 2026-12-31 09:00' }, /has passed/);
  bad({ leadMinutes: 5 }, /30 minutes to 14 days/);
  bad({ sources: [{ kind: 'document', path: '../secrets.md' }] }, /inside this repository/);
  bad({ media: { assets: ['/etc/hosts'] } }, /inside this repository/);
});
