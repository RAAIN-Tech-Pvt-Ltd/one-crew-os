// Writes the archives of a release byte by byte, so one built on Windows is the same as one built on Linux: a tar made by
// Windows has no permission to run a program, and the command inside would not start.
import { gzipSync } from 'node:zlib';

const field = (text, length) => { const b = Buffer.alloc(length); b.write(text, 'utf8'); return b; };
const octal = (n, length) => field(`${n.toString(8).padStart(length - 1, '0')}\0`, length);

/** A path longer than 100 bytes is split at a slash into the two fields tar has for it. */
function split(path) {
  if (Buffer.byteLength(path) <= 100) return ['', path];
  for (let at = path.indexOf('/'); at > 0; at = path.indexOf('/', at + 1)) {
    if (Buffer.byteLength(path.slice(0, at)) <= 155 && Buffer.byteLength(path.slice(at + 1)) <= 100) return [path.slice(0, at), path.slice(at + 1)];
  }
  throw new Error(`${path} is too long for a tar archive`);
}

/**
 * Files, folders and links, each with a path in forward slashes; `mode` is 0o755 for what runs.
 * @param {{ path: string, data?: Buffer | string, mode?: number, link?: string, dir?: boolean }[]} entries
 */
export function tarGz(entries, mtime = Math.floor(Date.now() / 1000)) {
  const blocks = [];
  for (const e of entries) {
    const data = Buffer.from(e.data ?? '');
    const [prefix, name] = split(e.dir && !e.path.endsWith('/') ? `${e.path}/` : e.path);
    const head = Buffer.concat([
      field(name, 100), octal(e.mode ?? (e.dir || e.link ? 0o755 : 0o644), 8), octal(0, 8), octal(0, 8), octal(data.length, 12), octal(mtime, 12),
      field('        ', 8), field(e.dir ? '5' : e.link ? '2' : '0', 1), field(e.link ?? '', 100), Buffer.from('ustar\x0000'),
      field('root', 32), field('root', 32), octal(0, 8), octal(0, 8), field(prefix, 155), Buffer.alloc(12),
    ]);
    head.write(`${head.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
    blocks.push(head, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

/** An `ar` archive, the outer layer of a Debian package. */
export function ar(files, mtime = Math.floor(Date.now() / 1000)) {
  const out = [Buffer.from('!<arch>\n')];
  for (const [name, data] of files) {
    out.push(Buffer.from(`${name.padEnd(16)}${String(mtime).padEnd(12)}${'0'.padEnd(6)}${'0'.padEnd(6)}${'100644'.padEnd(8)}${String(data.length).padEnd(10)}\`\n`), data);
    if (data.length % 2) out.push(Buffer.from('\n'));
  }
  return Buffer.concat(out);
}
