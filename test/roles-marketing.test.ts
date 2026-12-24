/** The marketing role's weekly note on company posts (#393). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { roleCommand } from '../src/core/roles/cli.ts';
import { READERS } from '../src/core/roles/builtin.ts';
import { briefings } from '../src/core/roles/service.ts';
import type { Metrics, Post } from '../src/core/social/types.ts';
import { social } from './fixtures/social.ts';

const NOW = Date.parse('2027-02-01T09:00:00Z'), DAY = 86_400_000;
const post = (n: number, topic: string, metrics?: Partial<Metrics>, days = 5, account = 'x:acme'): Post => ({
  id: `P-${n}`, plan: 'S-1', topic, accounts: [account], slot: NOW - days * DAY, state: 'published', versions: [{ n: 1, at: 0, by: 'model', variants: [], used: [{ ref: `docs/${n}.md`, title: '' }], hash: 'h' }], approvals: [],
  results: [{ account, state: 'published', attempts: 1, at: NOW - days * DAY, id: String(n), ...(metrics ? { metrics: { at: NOW, ...metrics } } : {}) }], history: [], createdAt: 0, updatedAt: 0,
}) as unknown as Post;
const note = (posts: Post[], tracked = ['docs/launch.md']): string[] => READERS.marketing!({ root: '.', settings: {} as never, api: { call: () => [] } as never, now: NOW, tracked: () => tracked, posts: () => posts }).brief ?? [];

test('the best and the worst posts are listed with their topic and sources', () => {
  const lines = note([post(1, 'Pricing', { views: 40, likes: 1 }), post(2, 'The new export', { views: 1204, likes: 31, comments: 4 }), post(3, 'A tip', { views: 300, likes: 2 }), post(4, 'Old news', { views: 9999 }, 40), post(5, 'Not counted')]);
  assert.deepEqual(lines.slice(1), [
    'Best post: "The new export" (P-2), 1,204 views, 31 likes, 4 comments. From docs/2.md.',
    'Best post: "A tip" (P-3), 300 views, 2 likes. From docs/3.md.',
    'Weakest post: "Pricing" (P-1), 40 views, 1 like. From docs/1.md.',
  ]);
});

test('a note stays within what a role may write, however long the topics are', () => {
  const lines = note([1, 2, 3, 4, 5, 6].map((n) => post(n, 'A very long topic '.repeat(20), { views: n })));
  assert.equal(lines.length, 5);
  assert.ok(lines.every((l) => l.length <= 200));
});

test('without counts the note says so, also beside a missing launch plan', () => {
  assert.equal(note([])[1], 'Posts: none went out in the last 30 days.');
  assert.match(note([post(1, 'Pricing')])[1]!, /^Posts: 1 went out .* no platform gave counts/);
  assert.deepEqual(note([], ['README.md']), ['Posts: none went out in the last 30 days.']);
});

test('the role run reads the posts of this workspace into its note', async (t) => {
  const s = social();
  t.after(() => s.store.close());
  s.store.addPost(s.plan, NOW - 5 * DAY, NOW - 6 * DAY);
  s.store.changePost('P-1', (p) => ({ ...p, state: 'published', results: post(1, '', { views: 1204 }).results }), NOW);
  const seams = { home: s.home, now: NOW, tracked: () => ['docs/launch.md'] };
  await roleCommand(['connect', 'github-issue'], s.root, () => {}, seams);
  await roleCommand(['on', 'marketing'], s.root, () => {}, seams);
  assert.equal(await roleCommand(['run', 'marketing'], s.root, () => {}, seams), 0);
  assert.match(briefings({ root: s.root, home: s.home }).map((b) => (b.text ?? []).join('\n')).join('\n'), /Best post: "The new export" \(P-1\), 1,204 views/);
});
