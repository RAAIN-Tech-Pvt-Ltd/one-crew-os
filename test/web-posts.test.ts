/** The Posts page: each account's version with its media, and answers held to the same rules as in the terminal (#392). */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { WebHost } from '../src/web/server.ts';
import { socialPageApi } from '../src/web/social-page.ts';
import { tick } from '../src/core/social/tick.ts';
import { inboxEntries } from '../src/core/roles/service.ts';
import { memorySecrets } from './fixtures/secrets.ts';
import { answer, people, social } from './fixtures/social.ts';

after(() => new Promise((r) => setTimeout(r, 250)));
function png(width: number, height: number): Buffer {
  const b = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  b.writeUInt32BE(width, 16); b.writeUInt32BE(height, 20);
  return b;
}
type Seen = { id: string; state: string; hash: string; version: number; variants: { account: string; text: string; media: { url: string; type: string; alt: string; made: boolean }[] }[]; history: { what: string }[]; approvals: { by: string; via: string }[] };
type Page = { paused: boolean; asksWho: boolean; approvers?: string[]; plans: { id: string; paused: boolean; ahead: number[] }[]; posts: Seen[] };

async function setup(o: { company?: boolean } = {}) {
  const accounts = ['x:acme', 'linkedin:acme'];
  const s = social({ files: { 'media/wide.png': png(1200, 675) }, plan: { accounts, at: 'weekly mon 09:00', media: { assets: ['media/wide.png'] } }, replies: [answer(accounts, (a) => `Exports are fast on ${a}.`)] });
  s.set(s.store.plans()[0]!.createdAt + 14 * 86_400_000);
  for (let i = 0; i < 9 && !s.store.posts().some((p) => p.state === 'waiting'); i++) { await tick(s.deps); s.set(s.now() + 86_400_000); }
  assert.ok(s.store.posts().some((p) => p.state === 'waiting'), JSON.stringify(s.store.posts().map((p) => [p.state, p.problems])));
  if (o.company) people(s.root);
  const page = socialPageApi({ root: s.root, home: s.home, now: s.now, secrets: memorySecrets(), env: {}, probe: async () => 200 });
  const read = async () => (await page.endpoints['social-posts']!(new URLSearchParams())) as Page;
  const act = async (name: string, body: object) => (await page.actions[name]!.run(body as Record<string, unknown>)) as { said: string };
  return { ...s, page, read, act };
}

test('the preview shows what each account gets, with its picture, and the dates the plan has ahead', async (t) => {
  const s = await setup();
  t.after(() => s.store.close());
  const d = await s.read();
  const post = d.posts.find((p) => p.state === 'waiting')!;
  assert.deepEqual(post.variants.map((v) => [v.account, v.text]), [['x:acme', 'Exports are fast on x:acme.'], ['linkedin:acme', 'Exports are fast on linkedin:acme.']]);
  assert.ok(d.plans[0]!.ahead.length >= 5, 'six weeks of a weekly plan');
  const media = post.variants[0]!.media[0]!;
  assert.deepEqual([media.type, media.alt, media.made], ['image/png', 'The export screen', false]);
  // The Inbox names the post, so its page shows this same preview.
  assert.equal(inboxEntries({ root: s.root, home: s.home })[0]!.post, post.id);

  const host = new WebHost({ endpoints: {}, files: s.page.files });
  const started = await host.start();
  t.after(() => host.stop());
  const base = `http://127.0.0.1:${started.port}`;
  const login = await fetch(`${base}/login?token=${started.url!.split('token=')[1]}`, { redirect: 'manual' });
  await login.arrayBuffer();
  const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const get = (path: string, headers: Record<string, string> = { cookie }) => fetch(base + path, { headers });
  const whole = await get(media.url);
  assert.deepEqual([whole.status, whole.headers.get('content-type')], [200, 'image/png']);
  const bytes = readFileSync(join(s.root, 'media/wide.png'));
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), bytes);
  const part = await get(media.url, { cookie, range: 'bytes=4-9' });
  assert.deepEqual([part.status, part.headers.get('content-range')], [206, `bytes 4-9/${bytes.length}`]);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(4, 10));
  for (const [path, headers, status] of [[media.url, {}, 401], [media.url, { cookie, range: 'bytes=99999-' }, 416], ['/api/media/..%2F..%2Fposts.db', { cookie }, 404], ['/api/media/none.png', { cookie }, 404]] as const) {
    const r = await get(path, headers);
    await r.arrayBuffer();
    assert.equal(r.status, status, path);
  }
});

test('an answer on the page takes the person the terminal takes, and only for the version they saw', async (t) => {
  const s = await setup({ company: true });
  t.after(() => s.store.close());
  const d = await s.read();
  assert.deepEqual([d.asksWho, d.approvers?.includes('department_lead')], [true, true]);
  const { id, hash } = d.posts.find((p) => p.state === 'waiting')!;
  await assert.rejects(s.act('social-approve', { id, hash }), /say who you are/);
  await assert.rejects(s.act('social-approve', { id, hash, by: 'sam' }), /sam is employee/);
  await assert.rejects(s.act('social-reject', { id, hash, by: 'audrey', words: 'no' }), /audrey is auditor/);
  await assert.rejects(s.act('social-approve', { id, by: 'maya' }), /version you saw/);
  assert.equal(s.page.actions['social-approve']!.confirm, true);
  await s.act('social-edit', { id, by: 'maya', account: 'x:acme', text: 'Exports take a second.' });
  await assert.rejects(s.act('social-approve', { id, hash, by: 'maya' }), /changed since you saw it/);
  const next = (await s.read()).posts.find((p) => p.id === id)!;
  assert.deepEqual([next.state, next.version, next.variants[0]!.text], ['waiting', 2, 'Exports take a second.']);
  assert.match((await s.act('social-approve', { id, hash: next.hash, by: 'maya' })).said, /is approved/);
  const end = (await s.read()).posts.find((p) => p.id === id)!;
  assert.deepEqual([end.state, end.approvals.map((a) => [a.by, a.via])], ['approved', [['maya', 'web']]]);
});

test('the page sends a post back, rejects one, and pauses a plan or all publishing', async (t) => {
  const s = await setup();
  t.after(() => s.store.close());
  const { id, hash } = (await s.read()).posts.find((p) => p.state === 'waiting')!;
  await assert.rejects(s.act('social-change', { id, hash, words: ' ' }), /what to change/);
  await s.act('social-pause', { on: true });
  const [plan] = (await s.read()).plans;
  await s.act('social-plan-pause', { id: plan!.id, on: true });
  let d = await s.read();
  assert.deepEqual([d.paused, d.plans[0]!.paused, d.plans[0]!.ahead], [true, true, []]);
  await s.act('social-plan-pause', { id: plan!.id, on: false });
  await s.act('social-pause', { on: false });
  d = await s.read();
  assert.deepEqual([d.paused, d.plans[0]!.paused], [false, false]);
  await s.act('social-reject', { id, hash, words: 'not this week' });
  assert.equal((await s.read()).posts.find((p) => p.id === id)!.state, 'rejected');
  assert.equal(s.page.actions['social-plan-remove']!.confirm, true);
  await s.act('social-plan-remove', { id: plan!.id });
  assert.deepEqual([(await s.read()).plans, (await s.read()).posts.some((p) => p.id === id)], [[], true]);
  // Planned again from the page, through the checks `social plan add` makes.
  await assert.rejects(s.act('social-plan-add', { topic: 'News', accounts: 'acme', at: 'weekly mon 09:00' }), /is not an account/);
  await assert.rejects(s.act('social-plan-add', { topic: 'News', accounts: 'x:acme', at: 'every 5m' }));
  await s.act('social-plan-add', { topic: 'News', accounts: 'x:acme, linkedin:acme', at: 'weekly mon 09:00' });
  const [made] = s.store.plans();
  assert.deepEqual([made!.topic, made!.accounts, made!.sources], ['News', ['x:acme', 'linkedin:acme'], [{ kind: 'search', query: 'News' }]]);
});
