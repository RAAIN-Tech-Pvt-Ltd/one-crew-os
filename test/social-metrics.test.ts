/** What the platforms counted for a post, kept with it (#393). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSchedule } from '../src/core/schedule/file.ts';
import { PUBLISHERS } from '../src/core/social/publisher.ts';
import { postLines } from '../src/core/social/cli.ts';
import { SOCIAL_JOB, syncJob } from '../src/core/social/tick.ts';
import type { Account, Platform } from '../src/core/social/types.ts';
import { approved, type Answer, type Asked } from './fixtures/publish.ts';

const DAY = 86_400_000;
const isStats = (a: Asked): boolean => a.url.includes('public_metrics');
function world(counts: () => Answer | Error) {
  return approved({
    plan: { accounts: ['x:acme'] }, refs: { 'x:acme': '42' },
    platform: (a) => (isStats(a) ? counts() : a.method === 'POST' && a.path === '/2/tweets' ? { status: 201, body: { data: { id: '900' } } } : { body: {} }),
  });
}

test('the counts of a published post are read once a day for 30 days and kept with it', async (t) => {
  let views = 1200;
  const s = await world(() => ({ body: { data: { public_metrics: { impression_count: views, like_count: 31, reply_count: 4, retweet_count: 2, quote_count: 1 } } } }));
  t.after(() => s.store.close());
  s.due();
  assert.deepEqual((await s.tick()).counted, [], 'nothing to count on the first day');
  const out = s.now();
  s.set(out + DAY);
  assert.deepEqual((await s.tick()).counted, ['P-1 x:acme']);
  assert.deepEqual(s.post().results[0]!.metrics, { at: out + DAY, views: 1200, likes: 31, comments: 4, shares: 3 });
  assert.match(postLines(s.post()).join('\n'), /1,200 views, 31 likes, 4 comments, 3 shares/);
  await s.tick();
  assert.equal(s.asked.filter(isStats).length, 1, 'once a day');
  views = 1500;
  s.set(out + 2 * DAY);
  await s.tick();
  assert.equal(s.post().results[0]!.metrics!.views, 1500);
  // The schedule stays while there is something to read, also with the plan gone, and ends after it.
  s.store.removePlan(s.plan.id);
  syncJob(s.root, s.store, s.now());
  assert.ok(readSchedule(s.root).jobs.some((j) => j.id === SOCIAL_JOB));
  s.set(out + 31 * DAY);
  assert.deepEqual((await s.tick()).counted, []);
  assert.equal(syncJob(s.root, s.store, s.now()), 'removed');
});

test('a read that fails keeps the last counts, says why, and waits a day', async (t) => {
  let down = false;
  const s = await world(() => (down ? { status: 403, body: { title: 'Forbidden', detail: 'not on this plan' } } : { body: { data: { public_metrics: { impression_count: 10, like_count: 1, reply_count: 0, retweet_count: 0, quote_count: 0 } } } }));
  t.after(() => s.store.close());
  s.due();
  await s.tick();
  const out = s.now();
  s.set(out + DAY);
  await s.tick();
  down = true;
  s.set(out + 2 * DAY);
  await s.tick();
  await s.tick();
  const m = s.post().results[0]!.metrics!;
  assert.deepEqual([m.views, m.likes], [10, 1]);
  assert.match(m.missing!, /not on this plan|Forbidden|403/);
  assert.equal(s.asked.filter(isStats).length, 2);
  assert.equal(s.post().results[0]!.state, 'published', 'the post itself is as it was');
  down = false;
  s.set(out + 3 * DAY);
  await s.tick();
  assert.equal(s.post().results[0]!.metrics!.missing, undefined);
});

const total = (n: number) => ({ summary: { total_count: n } });
const insight = (name: string, value: number) => ({ name, period: 'lifetime', values: [{ value }] });
const cases: [string, Platform, string, unknown, object, RegExp][] = [
  ['linkedin', 'linkedin', 'urn:li:share:9', { elements: [{ totalShareStatistics: { impressionCount: 50, likeCount: 5, commentCount: 1, shareCount: 2 } }] }, { views: 50, likes: 5, comments: 1, shares: 2 }, /organizationalEntity=urn%3Ali%3Aorganization%3A77&shares=List\(urn%3Ali%3Ashare%3A9\)/],
  ['a LinkedIn post nobody saw', 'linkedin', 'urn:li:ugcPost:9', { elements: [] }, { views: 0, likes: 0, comments: 0, shares: 0 }, /&ugcPosts=List\(/],
  ['facebook', 'facebook', '77_9', { reactions: total(5), comments: total(1), insights: { data: [insight('post_media_view', 60)] } }, { views: 60, likes: 5, comments: 1, shares: 0 }, /77_9\?fields=.*post_media_view/],
  ['a reel', 'facebook', '99', { views: 70, likes: total(6), comments: total(2) }, { views: 70, likes: 6, comments: 2 }, /99\?fields=views/],
  ['instagram', 'instagram', '88', { data: [insight('views', 80), insight('likes', 7), insight('comments', 3), insight('shares', 1)] }, { views: 80, likes: 7, comments: 3, shares: 1 }, /88\/insights\?metric=views,likes,comments,shares/],
  ['youtube, whose likes are hidden', 'youtube', 'v1', { items: [{ statistics: { viewCount: '90', commentCount: '4' } }] }, { views: 90, comments: 4 }, /part=statistics&id=v1/],
  ['tiktok', 'tiktok', '700', { data: { videos: [{ id: 700, view_count: 100, like_count: 8, comment_count: 5, share_count: 2 }] }, error: { code: 'ok' } }, { views: 100, likes: 8, comments: 5, shares: 2 }, /video\/query\/\?fields=id,view_count/],
];
for (const [name, platform, id, body, want, asked] of cases) {
  test(`counts are read from ${name}`, async () => {
    const urls: string[] = [];
    const account = { id: `${platform}:acme`, ref: 'urn:li:organization:77' } as Partial<Account> as Account;
    const got = await PUBLISHERS[platform].metrics({ account, token: 't', now: Date.now, sleep: async () => {}, fetch: async (url) => { urls.push(url); return new Response(JSON.stringify(body)); } }, id);
    assert.deepEqual(got, want);
    assert.match(urls[0]!, asked);
  });
}

test('a platform without counts is an answer, never a zero', async () => {
  const j = { account: {} as Account, token: 't', now: Date.now, sleep: async () => {}, fetch: async () => new Response('{"items":[]}') };
  await assert.rejects(PUBLISHERS.youtube.metrics(j, 'v1'), /no counts/);
  await assert.rejects(PUBLISHERS.tiktok.metrics(j, 'v_pub_file~v2.1'), /public videos only/);
});
