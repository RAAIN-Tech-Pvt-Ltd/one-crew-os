/** Publishing to LinkedIn and X: the approved version, once, with where it went (#389). */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { verifyAudit } from '../src/core/hub/audit.ts';
import { inboxEntries } from '../src/core/roles/service.ts';
import { approvePost, editPost } from '../src/core/social/approval.ts';
import { socialCommand } from '../src/core/social/cli.ts';
import { commentary } from '../src/core/social/linkedin.ts';
import { publishDue } from '../src/core/social/publisher.ts';
import { asWritten } from '../src/core/social/x.ts';
import { latest } from '../src/core/social/types.ts';
import { approved, type Answer, type Asked } from './fixtures/publish.ts';
import { answer, at } from './fixtures/social.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const URN = 'urn:li:share:123';
const posts = (a: Asked[]): Asked[] => a.filter((c) => c.method === 'POST' && (c.path === '/rest/posts' || c.path === '/2/tweets'));
const good = (a: Asked): Answer | undefined => {
  if (a.method === 'POST' && a.path === '/rest/posts') return { status: 201, headers: { 'x-restli-id': URN } };
  if (a.method === 'POST' && a.path === '/2/tweets') return { status: 201, body: { data: { id: '900' } } };
  return { body: {} };
};
const li = { plan: { accounts: ['linkedin:acme'] } };

test('an approved post goes out at its time, once, and the record says where', async (t) => {
  const s = await approved({ platform: good, refs: { 'x:acme': '42' } });
  t.after(() => s.store.close());
  await s.tick();
  assert.equal(s.asked.length, 0, 'not before its time');
  s.due();
  assert.deepEqual((await s.tick()).published, ['P-1']);
  await s.tick();
  assert.equal(posts(s.asked).length, 2);
  const p = s.post();
  assert.equal(p.state, 'published');
  assert.deepEqual(p.results.map((r) => [r.account, r.state, r.id, r.url]), [['x:acme', 'published', '900', 'https://x.com/i/status/900'], ['linkedin:acme', 'published', URN, `https://www.linkedin.com/feed/update/${URN}/`]]);
  const sent = posts(s.asked).find((c) => c.path === '/rest/posts')!;
  assert.deepEqual([sent.headers.authorization, sent.headers['linkedin-version'], sent.json.author, sent.json.lifecycleState, sent.json.visibility], ['Bearer token-linkedin:acme', '202609', 'urn:li:organization:77', 'PUBLISHED', 'PUBLIC']);
  assert.ok(readFileSync(s.store.trail, 'utf8').includes(URN));
  assert.equal(verifyAudit(s.store.trail).ok, true);
});

for (const [platform, account, ref] of [['LinkedIn', 'linkedin:acme', 'urn:li:organization:77'], ['X', 'x:acme', '42']] as const) {
  test(`a first answer that never came does not post twice on ${platform}`, async (t) => {
    let shown = false;
    const listed = () => (platform === 'X' ? { body: { data: shown ? [{ id: '900', text: 'Exports now finish in seconds. See https://t.co/x', created_at: new Date(at('2027-01-10 09:01')).toISOString(), entities: { urls: [{ url: 'https://t.co/x', expanded_url: 'https://acme.dev/export' }] } }] : [] } } : { body: { elements: shown ? [{ id: URN, commentary: posts(s.asked)[0]!.json.commentary, createdAt: at('2027-01-10 09:01') }] : [] } });
    const s = await approved({
      plan: { accounts: [account] }, refs: { [account]: ref }, replies: [answer([account], 'Exports now finish in seconds. See https://acme.dev/export')],
      platform: (a) => (posts([a]).length ? new DOMException('The operation was aborted due to timeout', 'TimeoutError') as unknown as Error : listed()),
    });
    t.after(() => s.store.close());
    s.due();
    await s.tick();
    let r = s.post().results[0]!;
    assert.deepEqual([s.post().state, r.state, r.attempts], ['approved', 'sending', 1], 'not known yet, and on record as such');
    await s.tick();
    assert.equal(posts(s.asked).length, 1, 'not looked at again before its time');
    shown = true;
    s.set('2027-01-10 09:16');
    await s.tick();
    r = s.post().results[0]!;
    assert.deepEqual([s.post().state, r.state, r.id], ['published', 'published', platform === 'X' ? '900' : URN]);
    assert.equal(posts(s.asked).length, 1, 'sent once');
  });
}

test('a request that did not arrive is sent again, and after the last try a person is told', async (t) => {
  let down = true;
  const s = await approved({ ...li, platform: (a) => (posts([a]).length && down ? { status: 503, body: { message: 'unavailable' } } : a.path === '/rest/posts' && a.method === 'GET' ? { body: { elements: [] } } : good(a)) });
  t.after(() => s.store.close());
  s.due();
  for (let i = 0; i < 6; i++) { await s.tick(); s.set(s.now() + 5 * 3_600_000); }
  assert.equal(posts(s.asked).length, 5);
  assert.deepEqual([s.post().state, s.post().results[0]!.state], ['blocked', 'failed']);
  assert.match(s.post().results[0]!.reason!, /look at the account before sending it again/);
  assert.equal(inboxEntries(s).filter((i) => i.title.includes('did not reach')).length, 1);
  down = false;
  const lines: string[] = [];
  assert.equal(await socialCommand(['retry', 'P-1'], s.root, { ...s.deps, home: s.home, out: (l) => lines.push(l) }), 0, lines.join());
  await s.tick();
  assert.equal(s.post().state, 'published');
});

test('an unapproved or changed post is refused by the publisher itself', async (t) => {
  const s = await approved({ ...li, platform: good });
  t.after(() => s.store.close());
  s.due();
  // Someone marks it approved without an approval, straight in the store.
  s.store.changePost('P-1', (p) => ({ ...p, approvals: [] }), s.now());
  assert.deepEqual((await publishDue(s.deps)).failed, ['P-1']);
  assert.equal(s.asked.length, 0);
  assert.match(s.post().problems![0]!, /fewer than 1 approval/);
  const v = latest(s.post())!;
  s.store.changePost('P-1', (p) => ({ ...p, state: 'approved', approvals: [{ by: 'x', at: 1, hash: v.hash, via: 'test' }], versions: [{ ...v, variants: [{ ...v.variants[0]!, text: 'Something else' }] }] }), s.now());
  assert.deepEqual((await publishDue(s.deps)).failed, ['P-1']);
  assert.match(s.post().problems![0]!, /words differ/);
  assert.equal(s.asked.length, 0);
});

test('a refusal by the platform is final and names the reason, without the token', async (t) => {
  const s = await approved({ ...li, platform: (a) => (posts([a]).length ? { status: 403, body: { message: 'Not enough permissions for token-linkedin:acme', status: 403 } } : good(a)) });
  t.after(() => s.store.close());
  s.due();
  await s.tick();
  await s.tick();
  assert.equal(posts(s.asked).length, 1);
  assert.match(s.post().results[0]!.reason!, /answered 403: Not enough permissions/);
  assert.ok(!JSON.stringify(s.post()).includes('token-linkedin'));
});

test('too many requests, quiet hours, a pause and the daily limit hold a post; none of them fails it', async (t) => {
  let busy = true;
  const s = await approved({ ...li, settings: { quiet: '08:00-10:00', daily: { linkedin: 1 } }, platform: (a) => (posts([a]).length && busy ? { status: 429, headers: { 'retry-after': '3600' }, body: {} } : good(a)) });
  t.after(() => s.store.close());
  s.due();
  await s.tick();
  assert.equal(s.asked.length, 0, 'quiet hours');
  s.set('2027-01-10 10:05');
  s.store.paused = true;
  await s.tick();
  assert.equal(s.asked.length, 0, 'paused');
  s.store.paused = false;
  await s.tick();
  assert.deepEqual([s.post().state, s.post().results[0]!.state, s.post().results[0]!.retryAt], ['approved', 'held', at('2027-01-10 11:05')]);
  busy = false;
  s.set('2027-01-10 11:06');
  await s.tick();
  assert.equal(s.post().state, 'published');
  // A second approved post the same day waits for midnight.
  s.store.changePost('P-1', (p) => ({ ...p, slot: p.slot - 60_000 }), s.now());
  const second = s.store.addPost(s.plan, at('2027-01-10 11:30'), s.now())!;
  const v = latest(s.post())!;
  s.store.changePost(second.id, (p) => ({ ...p, state: 'approved', versions: [v], approvals: [{ by: 'x', at: 1, hash: v.hash, via: 'test' }] }), s.now());
  s.set('2027-01-10 11:31');
  await s.tick();
  assert.match(s.store.post(second.id).results[0]!.reason!, /1 posts went there today/);
  s.set('2027-01-11 10:01');
  await s.tick();
  assert.equal(s.store.post(second.id).state, 'published');
});

test('a signed-out account holds its part; the other account still gets the post', async (t) => {
  const s = await approved({ refs: { 'x:acme': '42' }, platform: good });
  t.after(() => s.store.close());
  s.store.changeAccount('linkedin:acme', (a) => ({ ...a, ended: 'the person left' }));
  s.due();
  await s.tick();
  assert.deepEqual(s.post().results.map((r) => [r.account, r.state]), [['x:acme', 'published'], ['linkedin:acme', 'held']]);
  assert.equal(s.post().state, 'approved');
  s.store.changeAccount('linkedin:acme', ({ ended: _, ...a }) => a);
  s.set(s.now() + 16 * 60_000);
  await s.tick();
  assert.equal(s.post().state, 'published');
  assert.equal(posts(s.asked).filter((c) => c.path === '/2/tweets').length, 1, 'X is not asked again');
});

test('an approved post this computer slept through takes the next date', async (t) => {
  const s = await approved({ plan: { accounts: ['linkedin:acme'], at: 'weekly sun 09:00' }, platform: good });
  t.after(() => s.store.close());
  s.set(s.post().slot + 3 * 86_400_000);
  const before = s.post().slot;
  assert.deepEqual((await s.tick()).moved, ['P-1']);
  assert.equal(s.asked.length, 0);
  assert.equal(s.post().slot, before + 7 * 86_400_000);
  assert.equal(s.post().state, 'approved', 'it is the same post, so the approval stands');
});

test('pictures and a video are uploaded first, and a post names them with their words', async (t) => {
  const files = { 'docs/a.png': PNG };
  const s = await approved({
    files, refs: { 'x:acme': '42' }, plan: { media: { assets: ['docs/a.png'] } }, replies: [answer(['x:acme', 'linkedin:acme'], 'Look', { alt: 'The export screen' })],
    platform: (a, all) => {
      if (a.url.includes('images?action=initializeUpload')) return { body: { value: { uploadUrl: 'https://www.linkedin.com/dms-uploads/1', image: 'urn:li:image:1' } } };
      if (a.path.startsWith('/rest/images/')) return { body: { status: all.filter((x) => x.path === a.path).length > 1 ? 'AVAILABLE' : 'PROCESSING' } };
      if (a.path === '/2/media/upload/initialize') return { body: { data: { id: 'm1' } } };
      if (a.path === '/2/media/upload/m1/finalize') return { body: { data: { id: 'm1', processing_info: { state: 'pending', check_after_secs: 2 } } } };
      if (a.url.includes('command=STATUS')) return { body: { data: { processing_info: { state: 'succeeded' } } } };
      return good(a);
    },
  });
  t.after(() => s.store.close());
  s.due();
  await s.tick();
  assert.equal(s.post().state, 'published', JSON.stringify(s.post().results));
  const [x, l] = posts(s.asked);
  assert.deepEqual(x!.json.media, { media_ids: ['m1'] });
  assert.deepEqual(l!.json.content, { media: { id: 'urn:li:image:1', altText: 'The export screen' } });
  assert.deepEqual(s.asked.find((c) => c.path === '/2/media/metadata')!.json, { id: 'm1', metadata: { alt_text: { text: 'The export screen' } } });
  const put = s.asked.find((c) => c.method === 'PUT')!;
  assert.deepEqual(Buffer.from(put.body as Uint8Array), readFileSync(join(s.store.mediaDir, latest(s.post())!.variants[0]!.media[0]!.file)));
  assert.deepEqual(s.waits, [2000, 5000]);
});

test('a media file changed after the approval stops everything', async (t) => {
  const s = await approved({ ...li, files: { 'docs/a.png': PNG }, plan: { accounts: ['linkedin:acme'], media: { assets: ['docs/a.png'] } }, platform: good });
  t.after(() => s.store.close());
  writeFileSync(join(s.store.mediaDir, latest(s.post())!.variants[0]!.media[0]!.file), 'other');
  s.due();
  await s.tick();
  assert.equal(s.asked.length, 0);
  assert.match(s.post().problems!.join(), /differs from the approved file/);
});

test('a person takes a post down, and can ask whether it is still there', async (t) => {
  const s = await approved({ ...li, platform: (a) => (a.method === 'DELETE' ? { status: 204 } : a.path.startsWith('/rest/posts/') ? { status: 404, body: {} } : good(a)) });
  t.after(() => s.store.close());
  s.due();
  await s.tick();
  const lines: string[] = [];
  const run = (...a: string[]) => socialCommand(a, s.root, { ...s.deps, home: s.home, out: (l) => lines.push(l) });
  assert.equal(await run('look', 'P-1'), 0);
  assert.equal(lines.at(-1), 'linkedin:acme: gone from the platform');
  assert.equal(await run('remove', 'P-1'), 0);
  assert.equal(s.asked.at(-1)!.path, `/rest/posts/${encodeURIComponent(URN)}`);
  assert.equal(s.post().results[0]!.state, 'removed');
  assert.equal(await run('remove', 'P-1'), 1);
  s.set(s.now() + 3_600_000);
  await s.tick();
  assert.equal(posts(s.asked).length, 1, 'a post taken down stays down');
});

test('text reaches LinkedIn as written, with hashtags as hashtags', () => {
  assert.equal(commentary('Fast (really) #export_v2, C# and a_b @x'), 'Fast \\(really\\) {hashtag|\\#|export\\_v2}, C\\# and a\\_b \\@x');
});

test('a post read back from X compares as it was written', () => {
  assert.equal(asWritten({ text: 'A &amp; B https://t.co/1 https://t.co/2', entities: { urls: [{ url: 'https://t.co/1', expanded_url: 'https://acme.dev/a' }, { url: 'https://t.co/2', expanded_url: 'https://x.com/acme/status/1/photo/1' }] } }), 'A & B https://acme.dev/a');
});

test('a post that was refused goes out again in new words, once they are approved', async (t) => {
  let refuse = true;
  const s = await approved({ ...li, platform: (a) => (posts([a]).length && refuse ? { status: 422, body: { message: 'duplicate' } } : good(a)) });
  t.after(() => s.store.close());
  s.due();
  await s.tick();
  assert.equal(s.post().state, 'blocked');
  refuse = false;
  await editPost(s.deps, 'P-1', 'sam', 'linkedin:acme', { text: 'Exports are quick now.' });
  await s.tick();
  assert.equal(s.post().state, 'waiting', 'it is not skipped for being late');
  approvePost(s.deps, 'P-1', { who: { id: 'the person at this computer' }, via: 'test' });
  await s.tick();
  assert.deepEqual([s.post().state, posts(s.asked).at(-1)!.json.commentary], ['published', 'Exports are quick now.']);
});
