/** Pictures and videos for a post, fitted to each platform (#384). ffmpeg makes and reads the fixtures; without it the video tests are skipped. */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { imageSize, mediaProblems, type MediaGenerator } from '../src/core/social/media.ts';
import { tick } from '../src/core/social/tick.ts';
import { answer, social } from './fixtures/social.ts';

const skip = spawnSync('ffmpeg', ['-version']).status === 0 ? false : 'ffmpeg is not installed here';
/** A 1x1 PNG with the size written in its header changed, which is all that is read from it. */
function png(width: number, height: number): Buffer {
  const b = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  b.writeUInt32BE(width, 16); b.writeUInt32BE(height, 20);
  return b;
}
const film = (file: string, seconds: number, size = '320x180') => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=5:duration=${seconds}`, '-pix_fmt', 'yuv420p', file]);
function make(o: Parameters<typeof social>[0], files: (root: string) => void) {
  const accounts = o?.plan?.accounts ?? ['x:acme'];
  const s = social({ replies: [answer(accounts, 'Exports are fast.')], ...o, plan: { ...o?.plan, accounts } });
  mkdirSync(join(s.root, 'media'), { recursive: true });
  files(s.root);
  return s;
}

test('a 16:9 video becomes an upright clip under the platform\'s length', { skip }, async (t) => {
  const s = make({ plan: { accounts: ['tiktok:acme', 'youtube:acme'], media: { clips: [{ file: 'media/demo.mp4', start: 1, seconds: 300 }] } } }, (root) => film(join(root, 'media/demo.mp4'), 6));
  t.after(() => s.store.close());
  assert.deepEqual((await tick(s.deps)).written, ['P-1'], String(s.store.post('P-1').problems));
  for (const v of s.store.post('P-1').versions[0]!.variants) {
    const m = v.media[0]!;
    assert.deepEqual([m.type, m.width, m.height, m.origin], ['video/mp4', 1080, 1920, 'clip']);
    assert.ok(m.seconds! > 3 && m.seconds! <= 5.5, `${m.seconds} seconds`);
    assert.equal(statSync(join(s.store.mediaDir, m.file)).size, m.bytes);
  }
  assert.match(s.store.post('P-1').versions[0]!.variants[1]!.media[0]!.from, /^media\/demo\.mp4@1\+180$/, 'cut to what YouTube Shorts take');
});

test('a picture that fits is used as it is, and Instagram gets a JPEG in a shape it takes', { skip }, async (t) => {
  const s = make({ plan: { accounts: ['linkedin:acme', 'instagram:acme'], media: { assets: ['media/wide.png'] } } }, (root) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=red:size=400x180', '-frames:v', '1', join(root, 'media/wide.png')]));
  t.after(() => s.store.close());
  await tick(s.deps);
  const [linkedin, instagram] = s.store.post('P-1').versions[0]!.variants.map((v) => v.media[0]!);
  assert.deepEqual([linkedin!.type, linkedin!.width, linkedin!.height], ['image/png', 400, 180]);
  assert.deepEqual(readFileSync(join(s.store.mediaDir, linkedin!.file)), readFileSync(join(s.root, 'media/wide.png')));
  assert.equal(instagram!.type, 'image/jpeg');
  assert.ok(instagram!.width! / instagram!.height! <= 1.92);
  assert.equal(linkedin!.alt, 'The export screen');
});

test('no generator runs unless the plan allows it and one is connected, and what it makes says so', async (t) => {
  let asked = 0;
  const generator: MediaGenerator = { name: 'stand-in', generate: async () => { asked++; return { bytes: png(1200, 630), type: 'image/png' }; } };
  const plain = make({}, () => {});
  const none = make({ plan: { media: { generate: true }, accounts: ['x:acme'] } }, () => {});
  const both = make({ plan: { media: { generate: true }, accounts: ['x:acme'] } }, () => {});
  const named = make({ plan: { media: { generate: true, assets: ['media/a.png'] }, accounts: ['x:acme'] } }, (root) => writeFileSync(join(root, 'media/a.png'), png(1200, 630)));
  t.after(() => { for (const s of [plain, none, both, named]) s.store.close(); });
  for (const s of [plain, both, named]) s.deps.media = { generator };
  await tick(plain.deps);
  assert.deepEqual([asked, plain.store.post('P-1').versions[0]!.variants[0]!.media], [0, []]);
  await tick(none.deps);
  assert.deepEqual(none.store.post('P-1').problems, ['x:acme: the plan allows made media, but no generator is connected']);
  await tick(named.deps);
  assert.deepEqual([asked, named.store.post('P-1').versions[0]!.variants[0]!.media[0]!.origin], [0, 'asset'], 'a named file comes first');
  await tick(both.deps);
  const m = both.store.post('P-1').versions[0]!.variants[0]!.media[0]!;
  assert.deepEqual([asked, m.origin, m.from], [1, 'generated', 'stand-in']);
});

test('a brand card carries the topic, and its words are its description', async (t) => {
  const s = make({ plan: { accounts: ['x:acme'], media: { brand: true } } }, () => {});
  t.after(() => s.store.close());
  let drawn = '';
  s.deps.media = { brand: { name: 'Acme', tagline: 'We ship', color: '#0e7490', points: [] }, render: async (svg) => { drawn = svg; return png(1200, 630); } };
  await tick(s.deps);
  const m = s.store.post('P-1').versions[0]!.variants[0]!.media[0]!;
  assert.match(drawn, /<title>Acme: The new export<\/title>/);
  assert.deepEqual([m.alt, m.origin, m.width], ['Acme: The new export', 'brand', 1200]);
});

test('a file that is missing, leads outside the repository or does not fit stops the post with the reason', async (t) => {
  const s = make({ plan: { accounts: ['x:acme', 'instagram:acme', 'youtube:acme'], media: { assets: ['media/link.png'] } } }, (root) => { const outside = join(mkdtempSync(join(tmpdir(), 'onecrew-outside-')), 'secret.png'); writeFileSync(outside, png(600, 600)); symlinkSync(outside, join(root, 'media/link.png')); });
  t.after(() => s.store.close());
  assert.deepEqual((await tick(s.deps)).blocked, ['P-1']);
  assert.match(s.store.post('P-1').problems![0]!, /x:acme: media\/link\.png leads outside this repository/);
  assert.equal(s.prompts.length, 1, 'the model is not asked again for a picture it cannot mend');
  const bare = (account: 'instagram:a' | 'tiktok:a') => ({ account, text: 'x', media: [] });
  assert.deepEqual(mediaProblems([bare('instagram:a'), bare('tiktok:a')]).length, 2);
});

test('the size of a PNG and a JPEG is read without another program', { skip }, (t) => {
  const s = make({}, (root) => { writeFileSync(join(root, 'media/a.png'), png(640, 480)); execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=blue:size=300x200', '-frames:v', '1', join(root, 'media/a.jpg')]); });
  t.after(() => s.store.close());
  assert.deepEqual(imageSize(join(s.root, 'media/a.png')), { width: 640, height: 480 });
  assert.deepEqual(imageSize(join(s.root, 'media/a.jpg')), { width: 300, height: 200 });
});
