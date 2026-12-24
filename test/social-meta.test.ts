/** Publishing to Facebook Pages and Instagram: limits hold a post, and a picture's address closes after use (#390). */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { hostOnHub } from '../src/core/hub/client.ts';
import { hostPicture, pictureAt } from '../src/core/hub/media.ts';
import { setStatus } from '../src/core/company/people.ts';
import { publishDue } from '../src/core/social/publisher.ts';
import { latest } from '../src/core/social/types.ts';
import { approved, type Answer, type Asked } from './fixtures/publish.ts';
import { hubFor, HUB } from './fixtures/social-chat.ts';
import { answer, at, people } from './fixtures/social.ts';

const noTools = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg';
const dir = mkdtempSync(join(tmpdir(), 'meta-'));
const jpeg = (name: string, color: string): Buffer => { const f = join(dir, name); execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=${color}:s=600x600`, '-frames:v', '1', f]); return readFileSync(f); };
const IG = 'instagram:acme', FB = 'facebook:acme', V = '/v26.0';

/** Instagram with one container per media call; it fetches each picture from the address it is given, as Meta does. */
async function insta(o: { files?: string[]; used?: number; platform?: (a: Asked, all: Asked[]) => Answer | Error | undefined } = {}) {
  const files = Object.fromEntries((o.files ?? ['a.jpg']).map((n, i) => [`docs/${n}`, jpeg(n, ['red', 'blue', 'green'][i]!)]));
  const quota = { used: o.used ?? 0 };
  const fetched: Promise<[number, string | null, number]>[] = [];
  let made = 0, origin = '';
  const s = await approved({
    files, refs: { [IG]: '900' }, plan: { accounts: [IG], media: { assets: Object.keys(files) } }, replies: [answer([IG], 'Exports now finish in seconds.', { alt: 'The export screen' })],
    platform: (a, all) => {
      const own = o.platform?.(a, all);
      if (own) return own;
      if (a.path.endsWith('/content_publishing_limit')) return { body: { data: [{ quota_usage: quota.used, config: { quota_total: 50, quota_duration: 86_400 } }] } };
      if (a.path === `${V}/900/media` && a.method === 'POST') { if (a.json.image_url) fetched.push(fetch(String(a.json.image_url).replace(HUB, origin)).then(async (r) => [r.status, r.headers.get('content-type'), (await r.arrayBuffer()).byteLength])); return { body: { id: `c${++made}` } }; }
      if (/\/c\d+$/.test(a.path)) return { body: { status_code: 'FINISHED' } };
      if (a.path === `${V}/900/media_publish`) return { body: { id: 'ig1' } };
      if (a.path === `${V}/ig1`) return { body: { permalink: 'https://www.instagram.com/p/abc/' } };
      return { body: { data: [] } };
    },
  });
  people(s.root);
  const h = await hubFor(s, {}, async () => ({ status: 200, json: async () => ({}) }));
  origin = h.origin;
  s.store.changePost('P-1', (p) => ({ ...p, approvals: p.approvals.map((x) => ({ ...x, by: 'maya' })) }), s.now());
  Object.assign(s.deps, { hub: h.hub });
  // While sam is signed in, this computer gets its own key for posts; sam's session is over long before the post is due.
  await hostOnHub({ url: HUB, home: s.home, secrets: s.secrets, http: h.hub }, jpeg('first.jpg', 'red'));
  s.due();
  const urls = () => s.asked.filter((a) => a.json.image_url).map((a) => String(a.json.image_url).replace(HUB, origin));
  return { ...s, quota, fetched, urls, h, publish: () => publishDue(s.deps), published: () => s.asked.filter((a) => a.path.endsWith('/media_publish')), close: () => { h.server.closeAllConnections(); h.server.close(); s.store.close(); } };
}

test('a picture goes to Instagram through an address that closes when the post is done', { skip: noTools }, async (t) => {
  const s = await insta();
  t.after(s.close);
  assert.deepEqual((await s.publish()).published, ['P-1'], JSON.stringify(s.post().results));
  const create = s.asked.find((a) => a.json.image_url)!;
  assert.deepEqual([create.json.caption, create.json.alt_text, create.headers.authorization], ['Exports now finish in seconds.', 'The export screen', 'Bearer token-instagram:acme']);
  assert.match(String(create.json.image_url), /^https:\/\/hub\.acme\.test\/m\/[\w-]{32}\.jpg$/);
  assert.deepEqual(await s.fetched[0], [200, 'image/jpeg', latest(s.post())!.variants[0]!.media[0]!.bytes], 'Meta could read it');
  assert.equal((await fetch(s.urls()[0]!)).status, 404, 'and nobody can after');
  assert.deepEqual(s.post().results.map((r) => [r.state, r.id, r.url]), [['published', 'ig1', 'https://www.instagram.com/p/abc/']]);
});

test('an address also closes by itself within the hour', { skip: noTools }, () => {
  const home = mkdtempSync(join(tmpdir(), 'hubhome-')), bytes = jpeg('x.jpg', 'red').toString('base64');
  const p = hostPicture(home, 'sam', bytes, 1000);
  assert.ok(pictureAt(home, p.path, 1000 + 3_599_000));
  assert.equal(pictureAt(home, p.path, 1000 + 3_600_001), undefined);
  assert.throws(() => hostPicture(home, 'sam', Buffer.from('<script>').toString('base64'), 1), /only a JPEG or PNG/);
  assert.equal(pictureAt(home, '/m/../index.json', 1000), undefined);
  rmSync(home, { recursive: true });
});

test('a post is held, not failed, while Instagram\'s 24 hours are used up', { skip: noTools }, async (t) => {
  const s = await insta({ used: 50 });
  t.after(s.close);
  await s.publish();
  assert.deepEqual([s.post().state, s.post().results[0]!.state, s.post().results[0]!.attempts], ['approved', 'held', 0]);
  assert.match(s.post().results[0]!.reason!, /50 posts in 24 hours/);
  assert.equal(s.urls().length, 0, 'nothing was uploaded');
  s.quota.used = 49;
  s.set('2027-01-10 10:05');
  await s.publish();
  assert.equal(s.post().state, 'published');
});

test('several pictures become one carousel', { skip: noTools }, async (t) => {
  const s = await insta({ files: ['a.jpg', 'b.jpg'] });
  t.after(s.close);
  await s.publish();
  const [, , album] = s.asked.filter((a) => a.path === `${V}/900/media`);
  assert.deepEqual([album!.json.media_type, album!.json.children, album!.json.caption], ['CAROUSEL', 'c1,c2', 'Exports now finish in seconds.']);
  assert.deepEqual(s.published().map((a) => a.json.creation_id), ['c3']);
});

test('a lost answer on Instagram asks the part whether it went public, and never makes a second post', { skip: noTools }, async (t) => {
  let state = 'FINISHED';
  const s = await insta({ platform: (a) => {
    if (a.path.endsWith('/media_publish')) return new TypeError('fetch failed');
    if (a.path.endsWith('/c1')) return { body: { status_code: state } };
    if (a.path === `${V}/900/media` && a.method === 'GET') return { body: { data: [{ id: 'ig7', caption: 'Exports now finish in seconds.', permalink: 'https://www.instagram.com/p/x/', timestamp: new Date(at('2027-01-10 09:01')).toISOString().replace('.000Z', '+0000') }] } };
    return undefined;
  } });
  t.after(s.close);
  await s.publish();
  assert.deepEqual([s.post().results[0]!.state, s.post().results[0]!.refs], ['sending', ['c1']]);
  state = 'PUBLISHED';
  s.set('2027-01-10 09:10');
  await s.publish();
  assert.deepEqual([s.post().state, s.post().results[0]!.id, s.published().length], ['published', 'ig7', 1]);
});

test('without a hub Instagram waits and says what is needed', { skip: noTools }, async (t) => {
  const s = await insta();
  t.after(s.close);
  rmSync(join(s.home, 'hub', 'address'));
  await s.publish();
  assert.deepEqual([s.post().state, s.post().results[0]!.state], ['approved', 'held']);
  assert.match(s.post().results[0]!.reason!, /onecrew hub address/);
});

test('Facebook gets text with its link, pictures with their words, and a reel that resumes', { skip: noTools }, async (t) => {
  const s = await approved({ refs: { [FB]: '77' }, plan: { accounts: [FB] }, replies: [answer([FB], 'See https://acme.dev/export for more')], platform: (a) => (a.path === `${V}/77/feed` ? { body: { id: '77_1' } } : undefined) });
  t.after(() => s.store.close());
  s.due();
  await s.tick();
  assert.deepEqual(s.asked[0]!.json, { message: 'See https://acme.dev/export for more', link: 'https://acme.dev/export' });
  assert.equal(s.post().results[0]!.url, 'https://www.facebook.com/77_1');

  const p = await approved({ files: { 'docs/a.jpg': jpeg('a.jpg', 'red') }, refs: { [FB]: '77' }, plan: { accounts: [FB], media: { assets: ['docs/a.jpg'] } }, replies: [answer([FB], 'Look', { alt: 'The export screen' })], platform: (a) => ({ body: { id: a.path.endsWith('/photos') ? 'ph1' : '77_2' } }) });
  t.after(() => p.store.close());
  p.due();
  await p.tick();
  const form = p.asked[0]!.body as FormData;
  assert.deepEqual([form.get('published'), form.get('alt_text_custom'), (form.get('source') as Blob).type], ['false', 'The export screen', 'image/jpeg']);
  assert.deepEqual(p.asked[1]!.json, { message: 'Look', attached_media: [{ media_fbid: 'ph1' }] });

  const clip = join(dir, 'v.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=540x960:d=4:r=24', '-pix_fmt', 'yuv420p', clip]);
  let broke = false;
  const v = await approved({
    files: { 'docs/v.mp4': readFileSync(clip) }, refs: { [FB]: '77' }, plan: { accounts: [FB], media: { assets: ['docs/v.mp4'] } }, replies: [answer([FB], 'Watch')],
    platform: (a) => {
      if (a.json.upload_phase === 'start') return { body: { video_id: 'v9', upload_url: 'https://rupload.facebook.com/video-upload/v26.0/v9' } };
      if (a.url.startsWith('https://rupload')) { if (!broke) { broke = true; return new TypeError('connection reset'); } return { body: { success: true } }; }
      if (a.path === `${V}/v9`) return { body: { status: { uploading_phase: { bytes_transfered: 1000 } } } };
      return { body: { success: true } };
    },
  });
  t.after(() => v.store.close());
  v.due();
  await v.tick();
  const sends = v.asked.filter((a) => a.url.startsWith('https://rupload'));
  assert.deepEqual(sends.map((a) => a.headers.offset), ['0', '1000']);
  assert.equal((sends[1]!.body as Uint8Array).length, Number(sends[1]!.headers.file_size) - 1000);
  assert.deepEqual([v.asked.at(-1)!.json.video_state, v.post().results[0]!.url], ['PUBLISHED', 'https://www.facebook.com/reel/v9']);
});

test('a computer\'s key for posts opens nothing else, and ends with the person', { skip: noTools }, async (t) => {
  const s = await insta();
  t.after(s.close);
  const { key } = JSON.parse(s.secrets.kept['hub.hub.acme.test.posts']!) as { key: string };
  const get = (path: string) => fetch(`${s.h.origin}${path}`, { headers: { authorization: `Bearer ${key}` } }).then((r) => r.status);
  assert.equal(await get('/api/posts?workspace=x'), 200);
  for (const path of ['/api/inbox', '/api/view', '/api/devices', '/api/posts/key']) assert.notEqual(await get(path), 200, path);
  setStatus(s.root, 'sam', 'offboarded');
  assert.equal(await get('/api/posts?workspace=x'), 401);
  await s.publish();
  assert.match(s.post().results[0]!.reason!, /key for posts has ended; sign in/);
  assert.equal(s.post().results[0]!.state, 'held');
});
