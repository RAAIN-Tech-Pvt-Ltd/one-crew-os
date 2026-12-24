/** An optional adapter on Node's built-in SQLite. It is created only when asked for; the default install never writes a database file. */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { refuseSecrets } from './guard.ts';
import { checkName, type Capabilities, type Json, type Storage } from './types.ts';

export class SqliteStorage implements Storage {
  readonly id = 'sqlite';
  private readonly db: DatabaseSync;
  private depth = 0;
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    // Loaded here, not at import, so a command that never opens a database prints no SQLite warning when it starts.
    const { DatabaseSync: Database } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    this.db = new Database(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS kv (collection TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (collection, key)) WITHOUT ROWID;');
  }

  capabilities(): Capabilities { return { transactions: 'atomic', concurrentWriters: true, query: 'sql' }; }

  get(collection: string, key: string): Json | undefined {
    const row = this.db.prepare('SELECT value FROM kv WHERE collection = ? AND key = ?').get(checkName('collection', collection), checkName('key', key)) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as Json) : undefined;
  }
  put(collection: string, key: string, value: Json): void {
    refuseSecrets(collection, key, value);
    this.db.prepare('INSERT INTO kv (collection, key, value) VALUES (?, ?, ?) ON CONFLICT (collection, key) DO UPDATE SET value = excluded.value').run(checkName('collection', collection), checkName('key', key), JSON.stringify(value));
  }
  delete(collection: string, key: string): boolean {
    return Number(this.db.prepare('DELETE FROM kv WHERE collection = ? AND key = ?').run(checkName('collection', collection), checkName('key', key)).changes) > 0;
  }
  keys(collection: string, prefix = ''): string[] {
    const rows = this.db.prepare('SELECT key FROM kv WHERE collection = ? ORDER BY key').all(checkName('collection', collection)) as { key: string }[];
    return rows.map((r) => r.key).filter((k) => k.startsWith(prefix));
  }
  collections(): string[] {
    return (this.db.prepare('SELECT DISTINCT collection FROM kv ORDER BY collection').all() as { collection: string }[]).map((r) => r.collection);
  }

  /** All or nothing: an error rolls every write in `fn` back. A transaction inside one joins it. */
  transaction<T>(fn: (tx: Storage) => T): T {
    if (this.depth > 0) return fn(this);
    this.db.exec('BEGIN IMMEDIATE');
    this.depth = 1;
    try {
      const out = fn(this);
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    } finally { this.depth = 0; }
  }
  close(): void { this.db.close(); }
}
