/** Publishing videos to YouTube and TikTok: an upload goes on from where it broke, and a private post is said to be one (#391). */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inboxEntries } from '../src/core/roles/service.ts';
import { visibilityNotes } from '../src/core/social/visibility.ts';
import { latest } from '../src/core/social/types.ts';
import { approved, type Answer, type Asked } from './fixtures/publish.ts';
import { answer } from './fixtures/social.ts';

const skip = spawnSync('ffmpeg', ['-version']).status !== 0 && 'needs ffmpeg';
const dir = mkdtempSync(join(tmpdir(), 'video-'));
/** A real clip, then made `size` bytes long, so that it needs several parts. */
const clip = (size = 0): Buffer => {
  const f = join(dir, 'v.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=540x960:d=4:r=24', '-pix_fmt', 'yuv420p', f]);
  const b = readFileSync(f);
  // A `free` box is space a player skips, so the file stays a valid video.
  if (size <= b.length) return b;
  const pad = Buffer.alloc(size - b.length);
  pad.writeUInt32BE(pad.length, 0);
  pad.write('free', 4);
  return Buffer.concat([b, pad]);
};
const YT = 'youtube:acme', TT = 'tiktok:acme', SESSION = 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=abc';
const start = (account: string, video: Buffer, platform: (a: Asked, all: Asked[]) => Answer | Error | undefined, settings?: object) => approved({
  files: { 'docs/v.mp4': video }, refs: { [account]: 'me' }, plan: { accounts: [account], media: { assets: ['docs/v.mp4'] } }, replies: [answer([account], 'Exports now finish in seconds.', { title: 'Quick exports' })], platform, ...(settings ? { settings } : {}),
});

/** A server that keeps what arrives, as YouTube's does. `breaks` says at which part, by number, the connection dies. */
function youtube(o: { breaks: number[]; keeps?: number; status?: string }) {
  const got = { bytes: 0, parts: 0, total: 0, starts: 0 };
  const platform = (a: Asked): Answer | Error | undefined => {
    if (a.method === 'POST') { got.starts++; got.total = Number(a.headers['x-upload-content-length']); return { headers: { location: SESSION } }; }
    const range = a.headers['content-range']!, m = /bytes (\d+)-(\d+)\/(\d+)/.exec(range);
    const answer = (): Answer => (got.bytes >= got.total ? { status: 201, body: { id: 'vid1', status: { privacyStatus: o.status ?? 'public' } } } : { status: 308, ...(got.bytes ? { headers: { range: `bytes=0-${got.bytes - 1}` } } : {}) });
    if (!m) return answer();
    assert.equal(Number(m[1]), got.bytes, 'the upload has no gap and nothing twice');
    assert.equal((a.body as Uint8Array).length, Number(m[2]) - Number(m[1]) + 1);
    if (o.breaks.includes(got.parts++)) { got.bytes += o.keeps ?? 0; return new TypeError('connection reset'); }
    got.bytes = Number(m[2]) + 1;
    return answer();
  };
  return { got, platform };
}

test('an interrupted YouTube upload goes on from the last part that arrived', { skip }, async (t) => {
  const MB = 1024 * 1024, y = youtube({ breaks: [1], keeps: MB });
  const s = await start(YT, clip(20 * MB), y.platform);
  t.after(() => s.store.close());
  s.due();
  await s.tick();
  assert.deepEqual([s.post().state, y.got.starts, y.got.bytes], ['published', 1, 20 * MB], JSON.stringify(s.post().results));
  const ranges = s.asked.filter((a) => a.method === 'PUT' && !a.headers['content-range']!.includes('*')).map((a) => a.headers['content-range']);
  assert.deepEqual(ranges.slice(0, 3), [`bytes 0-${8 * MB - 1}/${20 * MB}`, `bytes ${8 * MB}-${16 * MB - 1}/${20 * MB}`, `bytes ${9 * MB}-${17 * MB - 1}/${20 * MB}`]);
  assert.deepEqual(s.asked[0]!.json, { snippet: { title: 'Quick exports', description: 'Exports now finish in seconds.' }, status: { privacyStatus: 'public' } });
  assert.deepEqual(s.post().results.map((r) => [r.id, r.url, r.visibility]), [['vid1', 'https://www.youtube.com/watch?v=vid1', undefined]]);
});

test('an upload this computer had to leave goes on at the next look, in the same upload', { skip }, async (t) => {
  const y = youtube({ breaks: [0, 1, 2, 3, 4] });
  const s = await start(YT, clip(), y.platform);
  t.after(() => s.store.close());
  s.due();
  await s.tick();
  assert.deepEqual([s.post().state, s.post().results[0]!.state, s.post().results[0]!.refs], ['approved', 'sending', [SESSION]]);
  s.set('2027-01-10 09:10');
  await s.tick();
  assert.deepEqual([s.post().state, y.got.starts], ['published', 1]);
});

test('YouTube says who can see the video, and that is on record', { skip }, async (t) => {
  const y = youtube({ breaks: [], status: 'private' });
  const s = await start(YT, clip(), y.platform);
  t.after(() => s.store.close());
  s.due();
  await s.tick();
  assert.equal(s.post().results[0]!.visibility, 'the channel itself');
  assert.match(s.post().history.at(-1)!.what + s.post().history.at(-2)!.what, /seen by the channel itself only/);
});

/** TikTok: a video is worked on for a while after its last part arrived. */
function tiktok(o: { waits?: number; end?: object; levels?: string[]; init?: Answer } = {}) {
  let waits = o.waits ?? 1;
  return (a: Asked): Answer | Error | undefined => {
    if (a.path.endsWith('/creator_info/query/')) return { body: { data: { creator_username: 'acme', privacy_level_options: o.levels ?? ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'], duet_disabled: true, max_video_post_duration_sec: 300 }, error: { code: 'ok' } } };
    if (a.path.endsWith('/video/init/')) return o.init ?? { body: { data: { publish_id: 'pub1', upload_url: 'https://open-upload.tiktokapis.com/video/?upload_id=1&upload_token=s3cret' }, error: { code: 'ok' } } };
    if (a.method === 'PUT') return { status: 201 };
    if (a.path.endsWith('/status/fetch/')) return { body: { data: waits-- > 0 ? { status: 'PROCESSING_UPLOAD' } : (o.end ?? { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: [] }), error: { code: 'ok' } } };
    return undefined;
  };
}
const inits = (s: { asked: Asked[] }) => s.asked.filter((a) => a.path.endsWith('/init/'));

test('a TikTok app that is not audited posts privately: the approver is told first, and the record says so', { skip }, async (t) => {
  const s = await start(TT, clip(), tiktok());
  t.after(() => s.store.close());
  assert.match(visibilityNotes(s.root, s.post()).join(), /tiktok:acme will be private: until TikTok has audited your app/);
  const item = inboxEntries(s, true).find((i) => i.post)!;
  assert.ok(item.wouldWrite.some((l) => l.startsWith('Note: tiktok:acme will be private')), 'the Inbox shows it where a person approves');
  s.due();
  await s.tick();
  const info = inits(s)[0]!.json.post_info as Record<string, unknown>;
  assert.deepEqual([info.privacy_level, info.disable_duet, info.disable_comment, info.is_aigc], ['SELF_ONLY', true, false, false]);
  assert.deepEqual(s.post().results.map((r) => [r.state, r.id, r.visibility]), [['published', 'pub1', 'the account itself']]);
});

test('an audited TikTok app posts publicly, in parts whose last one takes the rest', { skip }, async (t) => {
  const MB = 1024 * 1024, size = 25 * MB + 7;
  const s = await start(TT, clip(size), tiktok({ end: { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: [712] } }), { apps: { tiktok: { clientId: 'key', secretEnv: 'TT_SECRET', audited: true } } });
  t.after(() => s.store.close());
  assert.deepEqual(visibilityNotes(s.root, s.post()), []);
  s.due();
  await s.tick();
  const init = inits(s)[0]!.json as { post_info: { privacy_level: string }; source_info: object };
  assert.equal(init.post_info.privacy_level, 'PUBLIC_TO_EVERYONE');
  assert.deepEqual(init.source_info, { source: 'FILE_UPLOAD', video_size: size, chunk_size: 10 * MB, total_chunk_count: 2 });
  assert.deepEqual(s.asked.filter((a) => a.method === 'PUT').map((a) => a.headers['content-range']), [`bytes 0-${10 * MB - 1}/${size}`, `bytes ${10 * MB}-${size - 1}/${size}`]);
  assert.deepEqual([s.post().results[0]!.url, s.post().results[0]!.visibility], ['https://www.tiktok.com/@acme/video/712', undefined]);
});

test('TikTok still working on a video is asked again later, not sent another one', { skip }, async (t) => {
  const s = await start(TT, clip(), tiktok({ waits: 25 }));
  t.after(() => s.store.close());
  s.due();
  await s.tick();
  assert.deepEqual([s.post().state, s.post().results[0]!.state, s.post().results[0]!.reason], ['approved', 'sending', 'TikTok is still working on the video']);
  for (const at of ['2027-01-10 09:10', '2027-01-10 09:20', '2027-01-10 09:30', '2027-01-10 09:40', '2027-01-10 09:50']) { s.set(at); await s.tick(); }
  assert.deepEqual([s.post().state, inits(s).length], ['published', 1]);
  assert.ok(!JSON.stringify(s.post()).includes('s3cret'), 'the address of the upload is a key, so it is not kept');
});

test('a draft waits in the TikTok inbox, and a refused video says why', { skip }, async (t) => {
  const app = { clientId: 'key', secretEnv: 'TT_SECRET', draft: true };
  const s = await start(TT, clip(), tiktok({ end: { status: 'SEND_TO_USER_INBOX' } }), { apps: { tiktok: app } });
  t.after(() => s.store.close());
  assert.match(visibilityNotes(s.root, s.post())[0]!, /gets a draft: someone finishes it in the TikTok app/);
  s.due();
  await s.tick();
  assert.match(inits(s)[0]!.path, /inbox\/video\/init/);
  assert.match(s.post().results[0]!.visibility!, /waits in the account's TikTok inbox/);
  const f = await start(TT, clip(), tiktok({ end: { status: 'FAILED', fail_reason: 'spam_risk' } }));
  t.after(() => f.store.close());
  f.due();
  await f.tick();
  assert.deepEqual([f.post().state, f.post().results[0]!.reason], ['blocked', 'TikTok did not take the video: spam_risk']);
  assert.equal(latest(f.post())!.n, 1);
});
