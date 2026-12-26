/** The default adapter: one JSON file per key under `<root>/<collection>/<key>.json`, written atomically. No database file is ever created. */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { refuseSecrets } from './guard.ts';
import { checkName, type Capabilities, type Json, type Storage } from './types.ts';

const LOCK_STALE_MS = 30_000;

export class FileStorage implements Storage {
  readonly id = 'files';
  private readonly root: string;
  private held = 0;
  constructor(root: string) { this.root = root; }

  capabilities(): Capabilities { return { transactions: 'serialized', concurrentWriters: true, query: 'none' }; }
  private path(collection: string, key: string): string { return join(this.root, checkName('collection', collection), `${checkName('key', key)}.json`); }

  get(collection: string, key: string): Json | undefined {
    const p = this.path(collection, key);
    return existsSync(p) ? readRecord<Json>(p, null) : undefined;
  }
  put(collection: string, key: string, value: Json): void {
    refuseSecrets(collection, key, value);
    writeJsonAtomic(this.path(collection, key), value);
  }
  delete(collection: string, key: string): boolean {
    const p = this.path(collection, key);
    if (!existsSync(p)) return false;
    rmSync(p);
    return true;
  }
  keys(collection: string, prefix = ''): string[] {
    const dir = join(this.root, checkName('collection', collection));
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter((k) => k.startsWith(prefix)).sort();
  }
  collections(): string[] {
    if (!existsSync(this.root)) return [];
    return readdirSync(this.root, { withFileTypes: true }).filter((e) => e.isDirectory() && this.keys(e.name).length > 0).map((e) => e.name).sort();
  }

  /** One writer at a time across processes, using a lock file. A throwing `fn` does not undo what it already wrote. */
  transaction<T>(fn: (tx: Storage) => T): T {
    if (this.held > 0) { this.held++; try { return fn(this); } finally { this.held--; } }
    mkdirSync(this.root, { recursive: true });
    const lock = join(this.root, '.storage.lock');
    const deadline = Date.now() + 10_000;
    for (;;) {
      try { writeFileSync(lock, String(process.pid), { flag: 'wx' }); break; } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        const since = statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
        if (since === undefined) continue; // let go between the two calls
        if (Date.now() - since > LOCK_STALE_MS) { rmSync(lock, { force: true }); continue; }
        if (Date.now() > deadline) throw new Error(`storage is locked by another process (${lock}); wait for it or remove the lock if that process is gone`);
        const until = Date.now() + 20;
        while (Date.now() < until) { /* spin */ }
      }
    }
    this.held = 1;
    try { return fn(this); } finally { this.held = 0; rmSync(lock, { force: true }); }
  }
  close(): void { /* nothing is held open */ }
}
