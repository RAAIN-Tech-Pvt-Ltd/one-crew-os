/** The moving picture of a phone: cut from the recorder's stream, read while it grows, and kept as a video (#398). */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Cutter, FrameTail, HEAD, inOrder, keep, sizeOf, writeMp4, type Frame } from '../src/core/qa/stream.ts';
import { codecOf, reader } from '../src/web/app/src/lib/frames.ts';

// Two seconds, 20 pictures each, every picture in two slices, and its description only once a second.
const film = readFileSync(new URL('fixtures/qa-phone/screen.h264', import.meta.url));
const cut = (sizes: number[]): Frame[] => {
  const out: Frame[] = [], c = new Cutter((f) => out.push(f));
  for (let at = 0, i = 0; at < film.length; i++) { const n = sizes[i % sizes.length]!; c.push(film.subarray(at, at + n)); at += n; }
  c.flush();
  return out;
};

test('the stream is cut into whole pictures, however it arrives', () => {
  const whole = cut([film.length]);
  assert.equal(whole.length, 40);
  assert.deepEqual(whole.flatMap((f, i) => (f.key ? [i] : [])), [0, 20]);
  for (const f of whole.filter((x) => x.key)) assert.equal(codecOf(f.data), 'avc1.42c00b', 'a key picture says how it is read');
  for (const sizes of [[1], [997], [3, 50, 7000]]) assert.deepEqual(cut(sizes).map((f) => f.data), whole.map((f) => f.data), String(sizes));
});

test('the last picture of a still screen comes without waiting for the next one', async () => {
  let got = 0;
  const c = new Cutter(() => { got++; }, 20);
  c.push(film);
  assert.equal(got, 39);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(got, 40);
});

test('a viewer starts at the newest key picture, gets each picture once, and one that fell behind skips ahead', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'qa-stream-')), 'live.h264'), frames = cut([997]), tail = new FrameTail(file), read = reader();
  const next = (t = tail): Frame[] => { const b = t.next(); return b ? read(b) as Frame[] : []; };
  assert.deepEqual([next().length, tail.gone], [0, false], 'nothing is there yet');
  for (const f of frames.slice(0, 5)) keep(file, f);
  // A picture that is still being written is not read.
  const part = readFileSync(file); writeFileSync(file, Buffer.concat([part, Buffer.alloc(HEAD + 1, 1)]));
  assert.equal(next().length, 5);
  writeFileSync(file, part);
  keep(file, frames[5]!);
  assert.deepEqual(next().map((f) => [f.key, f.at]), [[false, frames[5]!.at]]);
  assert.equal(next().length, 0);
  for (const f of frames.slice(6, 25)) keep(file, f);
  assert.deepEqual(next().map((f) => f.key), [true, false, false, false, false]);
  assert.equal(next(new FrameTail(file)).length, 5);
});

test('the video shows each picture as long as it was on the screen, without ffmpeg', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-stream-')), from = join(dir, 'live.h264'), to = join(dir, 'video.mp4'), frames = cut([997]);
  frames.forEach((f, i) => keep(from, { ...f, at: 1000 + i * 50 + (i > 9 ? 3000 : 0) }));
  assert.equal(writeMp4(from, to), true);
  const sps = frames[0]!.data.subarray(4);
  assert.deepEqual(sizeOf(sps), { width: 90, height: 200 });
  const probe = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=nb_read_frames,width,height,duration', '-of', 'json', to], { encoding: 'utf8' });
  if (probe.error) return t.diagnostic('ffprobe is not here, so the video was not read back');
  assert.equal(probe.stderr, '');
  const s = (JSON.parse(probe.stdout) as { streams: { nb_read_frames: string; width: number; height: number; duration: string }[] }).streams[0]!;
  assert.deepEqual([s.nb_read_frames, s.width, s.height, Number(s.duration)], ['40', 90, 200, 5.95]);
  writeFileSync(from, '');
  assert.equal(writeMp4(from, to), false, 'nothing recorded is no video');
});

test('a recorder that does not say its pictures come in order has it said for it', () => {
  // Descriptions of 1080 by 2400 pictures, as ffmpeg's trace_headers reads them: one with nothing about playing, one with
  // times only, and one that already says it.
  const hex = (h: string): Buffer => Buffer.from(h, 'hex'), said = hex('67640032acb28088025bcbe022000003000200000300781e3064b0');
  for (const [from, to] of [['67640032acb28088025bcba0', '67640032acb28088025bcbc03682211960'], ['67640032acb28088025bcbe0220000030002000003007808', '67640032acb28088025bcbe022000003000200000300781b41108cb0']] as const) {
    assert.equal(inOrder(hex(from)).toString('hex'), to);
    assert.deepEqual(sizeOf(hex(to)), { width: 1080, height: 2400 });
    assert.equal(inOrder(hex(to)).toString('hex'), to, 'said once');
  }
  assert.equal(inOrder(said), said);
});
