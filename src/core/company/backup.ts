/**
 * Encrypted backups of what only the company server has: staff records with their history, hours and leave, and the
 * company repository when it is not on GitHub. The server keeps only the half of the key that locks a backup. The half
 * that opens one, the recovery key, is shown to the owner once, so someone who takes the server's backups cannot read them.
 *
 * Sign-ins (GitHub, Google, AI accounts) are left out: a restored server asks for them again.
 */
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { companyDatabase, STAFF, staffApart, staffFolder } from './home.ts';

const MAGIC = Buffer.from('OCBK1\n'), KEEP = 14, DAY = 86_400_000;
interface Settings { version: 1; key: string; made: string; tested?: string; last?: { at: string; file: string; bytes: number }; problem?: string }
interface Packed { version: 1; at: string; files: { name: string; hash: string; data: string }[] }
const folder = (home: string): string => join(home, 'backups');
const settingsFile = (home: string): string => join(folder(home), 'backups.json');
const read = (home: string): Settings | undefined => readRecord<Settings | null>(settingsFile(home), null) ?? undefined;
const keep = (home: string, s: Settings): void => writeJsonAtomic(settingsFile(home), s, 0o600);
const digest = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

export interface BackupState { on: boolean; made?: string; tested?: string; last?: { at: string; file: string; bytes: number }; problem?: string; files: { file: string; at: string }[]; due: boolean }
const listed = (home: string): string[] => (existsSync(folder(home)) ? readdirSync(folder(home)).filter((f) => /^onecrew-[\dTZ-]+\.ocbackup$/.test(f)).sort().reverse() : []);
export function backupState(home: string, now = Date.now()): BackupState {
  const s = read(home);
  return { on: s !== undefined, ...(s ? { made: s.made, ...(s.tested ? { tested: s.tested } : {}), ...(s.last ? { last: s.last } : {}), ...(s.problem ? { problem: s.problem } : {}) } : {}), files: listed(home).map((file) => ({ file, at: file.slice(8, -9) })), due: s !== undefined && now - Date.parse(s.last?.at ?? '1970-01-01') >= DAY };
}

/** Turns backups on with a new key. The recovery key is returned once and kept nowhere; older backups still need their own. */
export function startBackups(home: string, now = Date.now()): string {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  const { problem: _p, tested: _t, ...had } = read(home) ?? { version: 1 as const, key: '', made: '' };
  keep(home, { ...had, key: publicKey.export({ format: 'jwk' }).x!, made: new Date(now).toISOString() });
  return `ocrk-${privateKey.export({ format: 'jwk' }).d!}`;
}
const pub = (x: string): KeyObject => createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x }, format: 'jwk' });
/** The point X25519 multiplies to get a public key, in the form Node takes. */
const PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');
function priv(key: string): KeyObject {
  const d = /^ocrk-([\w-]{43})$/.exec(key.trim())?.[1];
  if (!d) throw new Error('that is not a recovery key; it begins with ocrk-');
  return createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(d, 'base64url')]), format: 'der', type: 'pkcs8' });
}
const xOf = (k: KeyObject): Buffer => Buffer.from((k.type === 'private' ? createPublicKey(k) : k).export({ format: 'jwk' }).x!, 'base64url');
const secret = (a: KeyObject, b: KeyObject, from: Buffer, to: Buffer): Buffer => Buffer.from(hkdfSync('sha256', diffieHellman({ privateKey: a, publicKey: b }), Buffer.concat([from, to]), 'onecrew backup', 32));

function lock(body: Buffer, key: string): Buffer {
  const one = generateKeyPairSync('x25519'), to = pub(key), from = xOf(one.publicKey), iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', secret(one.privateKey, to, from, xOf(to)), iv);
  c.setAAD(MAGIC);
  const sealed = Buffer.concat([c.update(body), c.final()]);
  return Buffer.concat([MAGIC, from, iv, c.getAuthTag(), sealed]);
}
function unlock(b: Buffer, key: string): Buffer {
  const mine = priv(key), n = MAGIC.length;
  if (b.length < n + 60 || !b.subarray(0, n).equals(MAGIC)) throw new Error('that is not a OneCrew OS backup');
  const from = b.subarray(n, n + 32), iv = b.subarray(n + 32, n + 44), tag = b.subarray(n + 44, n + 60);
  const d = createDecipheriv('aes-256-gcm', secret(mine, pub(from.toString('base64url')), from, xOf(mine)), iv);
  d.setAAD(MAGIC); d.setAuthTag(tag);
  try { return Buffer.concat([d.update(b.subarray(n + 60)), d.final()]); } catch { throw new Error('the recovery key does not open this backup, or the backup is damaged'); }
}

const sqlite = (): typeof import('node:sqlite') => createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
/** A whole copy of a database others may be writing to. */
function copyOf(file: string): Buffer {
  const at = join(mkdtempSync(join(tmpdir(), 'onecrew-db-')), 'copy.sqlite'), db = new (sqlite().DatabaseSync)(file);
  try { db.exec('PRAGMA busy_timeout = 5000'); db.prepare('VACUUM INTO ?').run(at); return readFileSync(at); } finally { db.close(); rmSync(dirname(at), { recursive: true, force: true }); }
}
function bundle(root: string): Buffer | undefined {
  const git = (args: string[]): { status: number | null; stdout: string } => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  if (git(['remote', 'get-url', 'origin']).status === 0 || git(['rev-parse', 'HEAD']).status !== 0) return undefined;
  const at = join(mkdtempSync(join(tmpdir(), 'onecrew-git-')), 'company.bundle');
  try { if (git(['bundle', 'create', at, '--all']).status !== 0) throw new Error('the company repository could not be packed'); return readFileSync(at); } finally { rmSync(dirname(at), { recursive: true, force: true }); }
}

function gather(root: string, home: string, now: number): Packed {
  const files: Packed['files'] = [], add = (name: string, b: Buffer): void => { files.push({ name, hash: digest(b), data: b.toString('base64') }); };
  if (staffApart(root)) {
    for (const n of [...STAFF, 'moved.json']) { const f = join(staffFolder(root), n); if (existsSync(f)) add(`staff/${n}`, readFileSync(f)); }
    const h = join(staffFolder(root), 'history.sqlite');
    if (existsSync(h)) add('staff/history.sqlite', copyOf(h));
  }
  const db = companyDatabase(root, home);
  if (existsSync(db)) add('records.sqlite', copyOf(db));
  const repo = bundle(root);
  if (repo) add('company.bundle', repo);
  return { version: 1, at: new Date(now).toISOString(), files };
}

/** Makes a backup now, keeps the last fourteen, and says when it could not. */
export function makeBackup(root: string, home: string, now = Date.now()): { file: string; bytes: number; files: string[] } {
  const s = read(home);
  if (!s) throw new Error('backups are not switched on: an owner does it on the Access page');
  try {
    const packed = gather(root, home, now);
    if (!packed.files.length) throw new Error('there is nothing to back up yet: move the staff records to this server first');
    const b = lock(gzipSync(JSON.stringify(packed)), s.key), file = `onecrew-${packed.at.replace(/\.\d+Z$/, 'Z').replaceAll(':', '-')}.ocbackup`, at = join(folder(home), file);
    writeFileSync(`${at}.part`, b, { mode: 0o600 });
    renameSync(`${at}.part`, at);
    for (const old of listed(home).slice(KEEP)) rmSync(join(folder(home), old));
    const { problem: _p, ...ok } = s;
    keep(home, { ...ok, last: { at: packed.at, file, bytes: b.length } });
    return { file, bytes: b.length, files: packed.files.map((f) => f.name) };
  } catch (e) { keep(home, { ...s, problem: (e as Error).message }); throw e; }
}
export function backupBytes(home: string, file: string): Buffer {
  if (!listed(home).includes(file)) throw Object.assign(new Error('that backup is not here any more'), { status: 404 });
  return readFileSync(join(folder(home), file));
}

const FILES = new Set([...STAFF.map((n) => `staff/${n}`), 'staff/moved.json', 'staff/history.sqlite', 'records.sqlite', 'company.bundle']);
/** Opens a backup and proves each part: whole, as it was written, and readable for what it is. */
export function openBackup(b: Buffer, key: string): { at: string; people: number; files: Map<string, Buffer> } {
  const p = JSON.parse(gunzipSync(unlock(b, key), { maxOutputLength: 1e9 }).toString('utf8')) as Packed, files = new Map<string, Buffer>();
  for (const f of p.files) {
    const d = Buffer.from(f.data, 'base64');
    if (!FILES.has(f.name)) throw new Error(`the backup holds ${f.name}, which is not one of its parts`);
    if (digest(d) !== f.hash) throw new Error(`${f.name} in the backup is damaged`);
    if (f.name.endsWith('.json')) JSON.parse(d.toString('utf8'));
    if (f.name.endsWith('.sqlite')) {
      const at = join(mkdtempSync(join(tmpdir(), 'onecrew-check-')), 'x.sqlite');
      try {
        writeFileSync(at, d, { mode: 0o600 });
        const db = new (sqlite().DatabaseSync)(at);
        try { const r = db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }; if (r.integrity_check !== 'ok') throw new Error(`${f.name} in the backup is damaged`); } finally { db.close(); }
      } finally { rmSync(dirname(at), { recursive: true, force: true }); }
    }
    files.set(f.name, d);
  }
  const staff = files.get('staff/employees.json');
  return { at: p.at, people: staff ? (JSON.parse(staff.toString('utf8')) as { employees: unknown[] }).employees.length : 0, files };
}

/** Opens the last backup with the owner's key, without changing anything, so a restore is known to work before it is needed. */
export function testBackup(home: string, key: string, now = Date.now()): string {
  const s = read(home), last = listed(home)[0];
  if (!s || !last) throw new Error('there is no backup yet: make one first');
  const r = openBackup(readFileSync(join(folder(home), last)), key);
  if (xOf(priv(key)).toString('base64url') !== s.key) throw new Error('this key opens the last backup, and the next ones are locked for a newer key. Make a backup, then test it with the newer key');
  keep(home, { ...s, tested: new Date(now).toISOString() });
  return `The backup of ${r.at.slice(0, 16).replace('T', ' ')} UTC opens and every part of it is whole: ${r.files.size} files, ${r.people} ${r.people === 1 ? 'person' : 'people'}.`;
}

/** Puts a backup in place of what this server has. What was there is kept beside it, named with the time. */
export function restoreBackup(root: string, home: string, b: Buffer, key: string, now = Date.now()): string[] {
  const r = openBackup(b, key), stamp = new Date(now).toISOString().replace(/[:.]/g, '-'), said: string[] = [];
  const put = (at: string, d: Buffer): void => { mkdirSync(dirname(at), { recursive: true, mode: 0o700 }); writeFileSync(`${at}.part`, d, { mode: 0o600 }); renameSync(`${at}.part`, at); };
  const staff = [...r.files].filter(([n]) => n.startsWith('staff/'));
  if (staff.length) {
    const to = staffFolder(root);
    if (existsSync(to)) { renameSync(to, `${to}.before-${stamp}`); said.push(`What was here is kept in ${basename(to)}.before-${stamp}`); }
    // The mark that makes them count goes last.
    for (const [n, d] of staff.sort(([a], [z]) => Number(a.endsWith('moved.json')) - Number(z.endsWith('moved.json')))) put(join(to, n.slice(6)), d);
    said.push(`Staff records: ${r.people} ${r.people === 1 ? 'person' : 'people'}, as of ${r.at.slice(0, 16).replace('T', ' ')} UTC`);
  }
  const hours = r.files.get('records.sqlite');
  if (hours) {
    const at = companyDatabase(root, home);
    for (const end of ['-wal', '-shm', '']) if (existsSync(at + end)) renameSync(at + end, `${at}.before-${stamp}${end}`);
    put(at, hours);
    said.push('Hours and leave');
  }
  const repo = r.files.get('company.bundle');
  if (repo) { const at = join(folder(home), `company-${stamp}.bundle`); put(at, repo); said.push(`The company repository is in ${at}. Bring it back with: git clone ${basename(at)} <folder>`); }
  return said;
}
