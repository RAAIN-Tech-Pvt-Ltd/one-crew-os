/**
 * The moving picture of a phone (issue 398). Android's own recorder gives H.264; each picture of it goes to one file as it
 * comes, which a viewer reads from its newest whole picture on, and at the end the same pictures become the run's video,
 * with nothing decoded or drawn again.
 */
import { appendFileSync, closeSync, fstatSync, openSync, readSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';

/** One picture, in the byte stream format of H.264, and when it came. A key picture needs no other one. */
export interface Frame { at: number; key: boolean; data: Buffer }

/** The moving picture of a case that is running. */
export const liveVideo = (runDir: string, caseId: string): string => join(runDir, 'live', `${caseId}.h264`);

const START = Buffer.from([0, 0, 1]), SPS = 7, PPS = 8;
/** The parts of a stretch of the stream, without their start codes. */
function units(b: Buffer): Buffer[] {
  const out: Buffer[] = [];
  for (let i = b.indexOf(START); i >= 0;) {
    const next = b.indexOf(START, i + 3);
    let end = next < 0 ? b.length : next;
    // No part ends in a zero, so zeros there belong to the next start code.
    while (end > i + 3 && b[end - 1] === 0) end--;
    if (end > i + 3) out.push(b.subarray(i + 3, end));
    i = next;
  }
  return out;
}
const kind = (unit: Buffer): number => unit[0]! & 31;
const isPicture = (unit: Buffer): boolean => kind(unit) >= 1 && kind(unit) <= 5;
/** A picture can come in several slices; the first of them starts at its first block. */
const begins = (unit: Buffer): boolean => !isPicture(unit) || (unit[1]! & 128) !== 0;

/**
 * Cuts the stream into pictures. The end of a picture shows only when the next one begins, and a still screen has no next
 * one, so what has arrived counts as whole after a short silence.
 */
export class Cutter {
  private rest: Buffer = Buffer.alloc(0);
  private set: Buffer[] = [];
  private frame: Buffer[] = [];
  private quiet: NodeJS.Timeout | undefined;
  private readonly out: (f: Frame) => void;
  private readonly silenceMs: number;
  constructor(out: (f: Frame) => void, silenceMs = 100) { this.out = out; this.silenceMs = silenceMs; }

  push(chunk: Buffer): void {
    clearTimeout(this.quiet);
    this.rest = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk;
    // The last part may go on in the next chunk.
    const last = this.rest.lastIndexOf(START);
    if (last > 0) { for (const u of units(this.rest.subarray(0, last))) this.take(u); this.rest = this.rest.subarray(last); }
    this.quiet = setTimeout(() => this.flush(), this.silenceMs);
  }
  /** What is here is all there is. */
  flush(): void {
    clearTimeout(this.quiet);
    for (const u of units(this.rest)) this.take(u);
    this.rest = Buffer.alloc(0);
    this.send();
  }
  private take(u: Buffer): void {
    if (begins(u)) this.send();
    // The recorder says how to read its pictures once, so it is kept and put before every key picture.
    if (kind(u) === SPS) this.set = [inOrder(u)]; else if (kind(u) === PPS) this.set.push(Buffer.from(u)); else if (isPicture(u)) this.frame.push(Buffer.from(u));
  }
  private send(): void {
    const f = this.frame;
    if (!f.length) return;
    this.frame = [];
    const key = kind(f[0]!) === 5;
    this.out({ at: Date.now(), key, data: Buffer.concat([...(key ? this.set : []), ...f].flatMap((u) => [Buffer.from([0, 0, 0, 1]), u])) });
  }
}

/** Before each picture: its length, whether it is a key picture, and its time. */
export const HEAD = 13;
export function packed(f: Frame): Buffer {
  const head = Buffer.alloc(HEAD);
  head.writeUInt32BE(f.data.length);
  head[4] = f.key ? 1 : 0;
  head.writeDoubleBE(f.at, 5);
  return Buffer.concat([head, f.data]);
}
export const keep = (file: string, f: Frame): void => appendFileSync(file, packed(f), { mode: 0o600 });

/** Where the whole pictures of a file begin, from a place in it on. */
function* heads(fd: number, from: number): Generator<{ pos: number; length: number; key: boolean; at: number }> {
  const size = fstatSync(fd).size, head = Buffer.alloc(HEAD);
  for (let pos = from; pos + HEAD <= size;) {
    readSync(fd, head, 0, HEAD, pos);
    const length = head.readUInt32BE();
    if (pos + HEAD + length > size) return;
    yield { pos, length, key: head[4] === 1, at: head.readDoubleBE(5) };
    pos += HEAD + length;
  }
}
const slice = (fd: number, from: number, to: number): Buffer => { const b = Buffer.alloc(to - from); readSync(fd, b, 0, b.length, from); return b; };

/** Reads such a file while it grows. */
export class FrameTail {
  /** Whether it was there and was taken away: the recording ended. */
  gone = false;
  private pos = 0;
  private readonly file: string;
  constructor(file: string) { this.file = file; }
  /** The pictures since the last look, packed. A viewer that fell behind goes on from the newest key picture. */
  next(): Buffer | undefined {
    let fd: number;
    try { fd = openSync(this.file, 'r'); } catch { this.gone = this.pos > 0; return undefined; }
    try {
      let from = this.pos ? this.pos : undefined, to = this.pos;
      for (const h of heads(fd, this.pos)) { if (h.key) from = h.pos; to = h.pos + HEAD + h.length; }
      if (from === undefined || to === from) return undefined;
      this.pos = to;
      return slice(fd, from, to);
    } finally { closeSync(fd); }
  }
}

/** Reads the bits a picture description is written in, with its numbers of variable length. */
class Bits {
  at = 0;
  readonly bits: string;
  /** A 3 after two zeros was put there so the data holds no start code. */
  constructor(unit: Buffer) { this.bits = [...unit].filter((x, i, a) => !(x === 3 && i > 1 && a[i - 1] === 0 && a[i - 2] === 0)).map((x) => x.toString(2).padStart(8, '0')).join(''); }
  read(n: number): number { const v = this.bits.slice(this.at, this.at += n); return v ? parseInt(v, 2) : 0; }
  skip(...n: number[]): void { for (const x of n) this.at += x; }
  ue(): number { const one = this.bits.indexOf('1', this.at), zeros = one < 0 ? 0 : one - this.at; this.at += zeros + 1; return 2 ** zeros - 1 + this.read(zeros); }
  se(): number { const v = this.ue(); return v % 2 ? (v + 1) / 2 : -v / 2; }
}
/** What the description of the pictures says, up to its last part, which is about playing them. */
function describe(sps: Buffer): { width: number; height: number; kept: number; r: Bits } {
  const r = new Bits(sps), profile = sps[1]!;
  r.skip(32); r.ue();
  let chroma = 1, separate = 0;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128].includes(profile)) {
    chroma = r.ue();
    if (chroma === 3) separate = r.read(1);
    r.ue(); r.ue(); r.skip(1);
    if (r.read(1)) for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) if (r.read(1)) for (let j = 0, last = 8, next = 8; j < (i < 6 ? 16 : 64); j++) { if (next) next = (last + r.se() + 256) % 256; last = next || last; }
  }
  r.ue();
  const order = r.ue();
  if (order === 0) r.ue(); else if (order === 1) { r.skip(1); r.se(); r.se(); for (let n = r.ue(); n > 0; n--) r.se(); }
  const kept = r.ue();
  r.skip(1);
  const across = r.ue() + 1, down = r.ue() + 1, whole = r.read(1);
  r.skip(whole ? 1 : 2);
  const cut = r.read(1) ? [r.ue(), r.ue(), r.ue(), r.ue()] : [0, 0, 0, 0], plain = separate || chroma === 0;
  const x = plain || chroma === 3 ? 1 : 2, y = (plain || chroma !== 1 ? 1 : 2) * (2 - whole);
  return { width: across * 16 - (cut[0]! + cut[1]!) * x, height: down * 16 * (2 - whole) - (cut[2]! + cut[3]!) * y, kept, r };
}
export const sizeOf = (sps: Buffer): { width: number; height: number } => { const { width, height } = describe(sps); return { width, height }; };

const ue = (n: number): string => { const v = (n + 1).toString(2); return '0'.repeat(v.length - 1) + v; };
/**
 * Says in the description that pictures are shown in the order they come. A recorder may leave that out, and a decoder then
 * holds the newest ones back in case an earlier one follows, so a screen that stopped changing would show late.
 */
export function inOrder(sps: Buffer): Buffer {
  const { r, kept } = describe(sps);
  let head = `${r.bits.slice(0, r.at)}1${'0'.repeat(8)}`;
  if (r.read(1)) {
    if (r.read(1) && r.read(8) === 255) r.skip(32);
    if (r.read(1)) r.skip(1);
    if (r.read(1)) { r.skip(4); if (r.read(1)) r.skip(24); }
    if (r.read(1)) { r.ue(); r.ue(); }
    if (r.read(1)) r.skip(65);
    const rates = (): number => { if (!r.read(1)) return 0; const n = r.ue() + 1; r.skip(8); for (let i = 0; i < n; i++) { r.ue(); r.ue(); r.skip(1); } r.skip(20); return 1; };
    if (rates() + rates()) r.skip(1);
    r.skip(1);
    if (r.bits[r.at] === '1') return sps;
    head = r.bits.slice(0, r.at);
  }
  const all = `${head}11${ue(2)}${ue(1)}${ue(16)}${ue(16)}${ue(0)}${ue(kept)}1`, out: number[] = [];
  for (let i = 0, zeros = 0; i < all.length; i += 8) {
    const x = parseInt(all.slice(i, i + 8).padEnd(8, '0'), 2);
    if (zeros > 1 && x < 4) { out.push(3); zeros = 0; }
    out.push(x);
    zeros = x ? 0 : zeros + 1;
  }
  return Buffer.from(out);
}

const u16 = (...v: number[]): Buffer => { const b = Buffer.alloc(v.length * 2); v.forEach((n, i) => b.writeUInt16BE(n, i * 2)); return b; };
const u32 = (...v: number[]): Buffer => { const b = Buffer.alloc(v.length * 4); v.forEach((n, i) => b.writeUInt32BE(n >>> 0, i * 4)); return b; };
const u64 = (...v: number[]): Buffer => { const b = Buffer.alloc(v.length * 8); v.forEach((n, i) => b.writeBigUInt64BE(BigInt(n), i * 8)); return b; };
const box = (type: string, ...parts: Buffer[]): Buffer => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length + 8), Buffer.from(type), body]); };
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

/** Writes the kept pictures as an MP4, each shown as long as it was on the screen. False when there is nothing to write. */
export function writeMp4(from: string, to: string): boolean {
  const src = openSync(from, 'r');
  let out: number | undefined, done = false;
  try {
    const sizes: number[] = [], times: number[] = [], places: number[] = [], keys: number[] = [];
    let set: Buffer[] = [], pos = 0;
    const put = (b: Buffer): void => { writeSync(out!, b); pos += b.length; };
    for (const h of heads(src, 0)) {
      if (!sizes.length && !h.key) continue;
      const parts = units(slice(src, h.pos + HEAD, h.pos + HEAD + h.length));
      if (!sizes.length) {
        set = parts.filter((u) => kind(u) === SPS || kind(u) === PPS);
        if (set.length < 2) return false;
        out = openSync(to, 'w', 0o600);
        put(box('ftyp', Buffer.from('isom'), u32(512), Buffer.from('isomiso2avc1mp41')));
        // The length of what follows is written at the end, in 64 bits.
        put(Buffer.concat([u32(1), Buffer.from('mdat'), u64(0)]));
      }
      const sample = Buffer.concat(parts.flatMap((u) => [u32(u.length), u]));
      places.push(pos); sizes.push(sample.length); times.push(h.at);
      if (h.key) keys.push(sizes.length);
      put(sample);
    }
    if (!sizes.length) return false;
    const start = places[0]! - 16, sps = set[0]!, { width, height } = sizeOf(sps);
    writeSync(out!, u64(pos - start), 0, 8, start + 8);
    // The last picture stays for a second.
    const lasts = times.map((t, i) => Math.max(1, Math.round((times[i + 1] ?? t + 1000) - t))), total = lasts.reduce((a, b) => a + b, 0);
    const table = (type: string, ...parts: Buffer[]): Buffer => box(type, u32(0), ...parts), pps = set.filter((u) => kind(u) === PPS);
    const how = box('avcC', Buffer.from([1, sps[1]!, sps[2]!, sps[3]!, 0xff, 0xe1]), u16(sps.length), sps, Buffer.from([pps.length]), ...pps.flatMap((p) => [u16(p.length), p]));
    const picture = box('avc1', Buffer.alloc(6), u16(1), Buffer.alloc(16), u16(width, height), u32(0x480000, 0x480000, 0), u16(1), Buffer.alloc(32), u16(24, 0xffff), how);
    const samples = box('stbl',
      table('stsd', u32(1), picture),
      table('stts', u32(lasts.length), u32(...lasts.flatMap((d) => [1, d]))),
      table('stss', u32(keys.length, ...keys)),
      table('stsc', u32(1, 1, 1, 1)),
      table('stsz', u32(0, sizes.length, ...sizes)),
      table('co64', u32(places.length), u64(...places)));
    const media = box('mdia',
      table('mdhd', u32(0, 0, 1000, total), u16(0x55c4, 0)),
      table('hdlr', u32(0), Buffer.from('vide'), Buffer.alloc(12), Buffer.from('screen\0')),
      box('minf', box('vmhd', u32(1), Buffer.alloc(8)), box('dinf', table('dref', u32(1), box('url ', u32(1)))), samples));
    writeSync(out!, box('moov',
      table('mvhd', u32(0, 0, 1000, total, 0x10000), u16(0x100, 0), u32(0, 0), MATRIX, Buffer.alloc(24), u32(2)),
      box('trak', box('tkhd', u32(3, 0, 0, 1, 0, total, 0, 0), u16(0, 0, 0, 0), MATRIX, u32(width * 65536, height * 65536)), media)), 0, undefined, pos);
    return (done = true);
  } finally {
    closeSync(src);
    if (out !== undefined) closeSync(out);
    if (!done) rmSync(to, { force: true });
  }
}
