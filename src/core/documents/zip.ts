/** Reads the parts of a zip file, which is what Word, Excel and PowerPoint files are. Limits keep a small file that unpacks to a huge one from filling the memory. */
import { inflateRawSync } from 'node:zlib';

const MOST_PARTS = 5_000, MOST_BYTES = 80 * 1024 * 1024;

/** The parts whose name `want` accepts, by name. */
export function unzip(file: Buffer, want: (name: string) => boolean): Map<string, Buffer> {
  const bad = (): never => { throw new Error('the file is damaged'); };
  let end = file.length - 22;
  while (end >= 0 && file.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) bad();
  const count = file.readUInt16LE(end + 10), out = new Map<string, Buffer>();
  if (count > MOST_PARTS) throw new Error('the file has too many parts to read');
  let at = file.readUInt32LE(end + 16), left = MOST_BYTES;
  for (let i = 0; i < count; i++) {
    if (at + 46 > file.length || file.readUInt32LE(at) !== 0x02014b50) bad();
    const method = file.readUInt16LE(at + 10), packed = file.readUInt32LE(at + 20), nameLength = file.readUInt16LE(at + 28), start = file.readUInt32LE(at + 42);
    const name = file.toString('utf8', at + 46, at + 46 + nameLength);
    if (want(name)) {
      if (start + 30 > file.length) bad();
      const from = start + 30 + file.readUInt16LE(start + 26) + file.readUInt16LE(start + 28), raw = file.subarray(from, from + packed);
      let body: Buffer;
      try { body = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: Math.max(1, left) }); } catch (e) { throw new Error((e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE' ? 'the file is too large to read' : 'the file is damaged'); }
      left -= body.length;
      if (left <= 0) throw new Error('the file is too large to read');
      out.set(name, body);
    }
    at += 46 + nameLength + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
  }
  return out;
}
