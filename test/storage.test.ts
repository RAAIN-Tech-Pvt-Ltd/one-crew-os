// Storage behind a port: files by default, SQLite optional, the same suite for both, and a checked migration between them.
import { ownDatabase } from './fixtures/own-database.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FileStorage } from '../src/core/storage/file.ts';
import { copyStorage, openStorage } from '../src/core/storage/index.ts';
import { SqliteStorage } from '../src/core/storage/sqlite.ts';
import { connectionUrl, RemoteStorage } from '../src/core/storage/remote.ts';
import { storageConformance } from './storage-conformance.ts';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'crew-storage-'));

storageConformance('the file adapter', () => new FileStorage(tmp()));
storageConformance('the SQLite adapter', () => new SqliteStorage(':memory:'));

const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(dir, e.name)).map((f) => join(e.name, f)) : [e.name]);

test('the default install writes repository files and no database file', () => {
  const dir = tmp();
  const s = openStorage('files:', dir);
  s.put('queue', 'job-1', { at: 1 });
  s.transaction((tx) => tx.put('queue', 'job-2', { at: 2 }));
  s.close();
  const files = walk(dir);
  assert.deepEqual(files.sort(), [join('queue', 'job-1.json'), join('queue', 'job-2.json')]);
  assert.ok(!files.some((f) => /\.(db|sqlite3?|db-wal|db-shm)$/.test(f)), 'no database file');
  // opening the default alone creates nothing
  const empty = tmp();
  openStorage('files:', empty).close();
  assert.deepEqual(readdirSync(empty), []);
});

test('files export into SQLite with matching counts and equal values', () => {
  const from = new FileStorage(tmp());
  for (let i = 0; i < 5; i++) from.put('queue', `job-${i}`, { at: i, tags: ['a', null] });
  from.put('ledger', 'day-1', [1, 2, 3]);
  from.put('settings', 'main', { fallback: true });
  const file = join(tmp(), 'data', 'onecrew.sqlite');
  const to = openStorage(`sqlite:${file}`, '');
  const report = copyStorage(from, to);
  assert.deepEqual(report, { collections: { ledger: 1, queue: 5, settings: 1 }, total: 7 });
  assert.deepEqual(to.collections(), ['ledger', 'queue', 'settings']);
  assert.deepEqual(to.get('queue', 'job-3'), { at: 3, tags: ['a', null] });
  to.close();
  assert.ok(existsSync(file), 'the database exists only because it was asked for');
  // and back again
  const back = new FileStorage(tmp());
  const again = openStorage(`sqlite:${file}`, '');
  assert.equal(copyStorage(again, back).total, 7);
  again.close();
  assert.deepEqual(back.get('ledger', 'day-1'), [1, 2, 3]);
});

test('a failed migration leaves the SQLite target unchanged', () => {
  const from = new FileStorage(tmp());
  from.put('a', 'one', 1);
  from.put('a', 'two', 2);
  const to = new SqliteStorage(':memory:');
  const real = to.put.bind(to);
  let calls = 0;
  to.put = (c, k, v) => { if (++calls === 2) throw new Error('disk full'); real(c, k, v); };
  assert.throws(() => copyStorage(from, to), /disk full/);
  assert.deepEqual(to.collections(), [], 'nothing was half-copied');
});

test('unknown and absent adapters are named plainly', () => {
  assert.throws(() => openStorage('postgres://x', tmp()), /not a connection string|not set|unknown storage/);
  assert.throws(() => openStorage('redis:x', tmp()), /unknown storage 'redis:x'/);
});

test('two writers on the file adapter do not lose a write', () => {
  const dir = tmp();
  const a = new FileStorage(dir);
  const b = new FileStorage(dir);
  a.transaction((tx) => { tx.put('c', 'n', 1); });
  b.transaction((tx) => { tx.put('c', 'm', 2); });
  assert.deepEqual(a.keys('c'), ['m', 'n']);
  assert.ok(!existsSync(join(dir, '.storage.lock')), 'the lock is released');
});

test('onecrew storage migrate copies, reports and refuses bad input', async () => {
  const { storageCommand } = await import('../src/core/storage/cli.ts');
  const dir = tmp();
  const src = new FileStorage(join(dir, 'src'));
  src.put('queue', 'a', 1);
  src.put('queue', 'b', 2);
  const out: string[] = [];
  assert.equal(storageCommand(['migrate', '--from', `files:${join(dir, 'src')}`, '--to', `sqlite:${join(dir, 'x.sqlite')}`], (t) => out.push(t)), 0);
  assert.match(out.join('\n'), /queue\s+2[\s\S]*Copied 2 value\(s\) and checked each/);
  assert.equal(storageCommand(['migrate', '--from', 'files:x'], () => undefined), 2);
  assert.equal(storageCommand(['migrate', '--from', 'files:x', '--to', 'postgres:y'], (t) => out.push(t)), 1);
  assert.equal(storageCommand([], () => undefined), 0);
});

test('a target that silently loses or changes a write is caught by the migration check', () => {
  const from = new FileStorage(tmp());
  from.put('a', 'one', 1);
  from.put('a', 'two', 2);
  const drops = new SqliteStorage(':memory:');
  const real = drops.put.bind(drops);
  drops.put = (c, k, v) => { if (k !== 'two') real(c, k, v); };
  assert.throws(() => copyStorage(from, drops), /migration check failed for a: 2 in the source, 1 in the target/);
  const changes = new SqliteStorage(':memory:');
  const real2 = changes.put.bind(changes);
  changes.put = (c, k, v) => real2(c, k, k === 'two' ? 99 : v);
  assert.throws(() => copyStorage(from, changes), /a\/two: the value differs/);
});

// The server adapters run when a server is given: ONECREW_TEST_POSTGRES and ONECREW_TEST_MONGODB hold connection strings.
const pgUrl = await ownDatabase(process.env.ONECREW_TEST_POSTGRES, 'storage');
const mongoUrl = await ownDatabase(process.env.ONECREW_TEST_MONGODB, 'storage');
let n = 0;
const unique = (): string => `t${Date.now().toString(36)}${n++}`;

if (pgUrl) {
  storageConformance('the PostgreSQL adapter', () => { const s = new RemoteStorage('postgres', pgUrl); for (const c of s.collections()) for (const k of s.keys(c)) s.delete(c, k); return s; });
  test('PostgreSQL rolls a failed transaction back, and a second connection sees committed writes', () => {
    const a = new RemoteStorage('postgres', pgUrl);
    const b = new RemoteStorage('postgres', pgUrl);
    const c = unique();
    try {
      assert.throws(() => a.transaction((tx) => { tx.put(c, 'one', 1); throw new Error('stop'); }), /stop/);
      assert.equal(b.get(c, 'one'), undefined);
      a.transaction((tx) => { tx.put(c, 'one', 1); tx.put(c, 'two', 2); });
      assert.deepEqual(b.keys(c), ['one', 'two']);
    } finally { for (const k of a.keys(c)) a.delete(c, k); a.close(); b.close(); }
  });
  test('files export into PostgreSQL with matching counts and equal values', () => {
    const from = new FileStorage(tmp());
    const c = unique();
    for (let i = 0; i < 4; i++) from.put(c, `k-${i}`, { i, tags: ['a', null] });
    const to = new RemoteStorage('postgres', pgUrl);
    try {
      assert.deepEqual(copyStorage(from, to).collections[c], 4);
      assert.deepEqual(to.get(c, 'k-2'), { i: 2, tags: ['a', null] });
    } finally { for (const k of to.keys(c)) to.delete(c, k); to.close(); }
  });
}

if (mongoUrl) {
  storageConformance('the MongoDB adapter', () => { const s = new RemoteStorage('mongodb', mongoUrl); for (const c of s.collections()) for (const k of s.keys(c)) s.delete(c, k); return s; });
}

test('a connection string with a password is refused, and one in the environment is read', () => {
  assert.throws(() => openStorage('postgres:postgres://me:secret@localhost/db', ''), /password; keep it in an environment variable/);
  assert.throws(() => openStorage('postgres:env:ONECREW_NOT_SET_XYZ', ''), /is not set/);
  assert.throws(() => openStorage('mongodb:nonsense', ''), /not a connection string/);
  assert.equal(connectionUrl('env:X', { X: 'postgres://h/db' }), 'postgres://h/db');
});

import { KeychainSecrets } from '../src/core/storage/keychain.ts';

test('the keychain provider asks the right program, and refuses odd names', () => {
  const calls: string[][] = [];
  const run = (file: string, args: string[]) => { calls.push([file, ...args]); return 's3cret\n'; };
  assert.equal(new KeychainSecrets(run, 'darwin').get('pg-url'), 's3cret');
  assert.equal(new KeychainSecrets(run, 'linux').get('pg-url'), 's3cret');
  assert.deepEqual(calls, [['security', 'find-generic-password', '-s', 'onecrew', '-a', 'pg-url', '-w'], ['secret-tool', 'lookup', 'service', 'onecrew', 'name', 'pg-url']]);
  assert.throws(() => new KeychainSecrets(run, 'linux').get('a b; rm'), /invalid secret name/);
  assert.equal(new KeychainSecrets(() => { throw new Error('missing'); }, 'linux').get('x'), undefined);
});

test('each operating system\'s store keeps a secret without putting it on a command line, long ones in parts', () => {
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    const kept = new Map<string, string>(), lines: string[] = [];
    const run = (file: string, args: string[], input = ''): string => {
      lines.push([file, ...args].join(' '));
      if (file === 'powershell.exe') {
        const [what, target, value] = input.trim().split('\t');
        if (what === 'set') kept.set(target!, Buffer.from(value!, 'base64').toString());
        if (what === 'delete') kept.delete(target!);
        return what === 'get' && kept.has(target!) ? `=${Buffer.from(kept.get(target!)!).toString('base64')}\r\n` : '-\r\n';
      }
      if (args[0] === '-i') { const m = /-a (\S+) -X (\S+)/.exec(input)!; kept.set(m[1]!, Buffer.from(m[2]!, 'hex').toString()); return ''; }
      const name = file === 'security' ? args[args.indexOf('-a') + 1]! : args.at(-1)!;
      if (args[0] === 'store') { kept.set(name, input); return ''; }
      if (args[0] === 'clear' || args[0] === 'delete-generic-password') { kept.delete(name); return ''; }
      if (!kept.has(name)) throw new Error('missing');
      return `${kept.get(name)}\n`;
    };
    const s = new KeychainSecrets(run, platform);
    const long = 'a"b\'c $(d) '.repeat(400);
    s.set('t', long);
    assert.equal(s.get('t'), long, platform);
    assert.ok([...kept.values()].every((v) => v.length < 1300), platform);
    s.set('t', 'short');
    assert.deepEqual([s.get('t'), kept.size], ['short', 1], 'the old parts are gone');
    s.delete('t');
    assert.deepEqual([s.get('t'), kept.size], [undefined, 0]);
    assert.ok(lines.every((l) => !l.includes('short') && !l.includes('$(d)')), platform);
  }
  assert.throws(() => new KeychainSecrets(() => { throw new Error('locked'); }, 'linux').set('t', 'v'), /did not keep t; on a server without one, set ONECREW_SECRETS_KEY/);
});
