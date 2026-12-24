/** Optional PostgreSQL and MongoDB adapters, over a worker that holds the driver. They exist only when asked for. */
import { refuseSecrets } from './guard.ts';
import { SyncBridge, type Kind } from './bridge.ts';
import { checkName, type Capabilities, type Json, type Storage } from './types.ts';

/**
 * The connection string for a spec target. A password is a credential and never sits in a spec, which is saved in
 * settings: name an environment variable instead (`env:ONECREW_PG_URL`).
 */
export function connectionUrl(target: string, env: NodeJS.ProcessEnv = process.env): string {
  if (target.startsWith('env:')) {
    const name = target.slice(4);
    const url = env[name];
    if (!url) throw new Error(`${name} is not set; it should hold the connection string`);
    return url;
  }
  let parsed: URL;
  try { parsed = new URL(target); } catch { throw new Error(`'${target}' is not a connection string; use a URL, or env:<NAME> for one kept in the environment`); }
  if (parsed.password) throw new Error('the connection string holds a password; keep it in an environment variable and use env:<NAME>');
  return target;
}

export class RemoteStorage implements Storage {
  readonly id: Kind;
  private readonly bridge: SyncBridge;
  private depth = 0;
  private readonly caps: Capabilities;

  constructor(kind: Kind, url: string) {
    this.id = kind;
    this.caps = kind === 'postgres' ? { transactions: 'atomic', concurrentWriters: true, query: 'sql' } : { transactions: 'none', concurrentWriters: true, query: 'none' };
    this.bridge = new SyncBridge(kind, url);
    // A connection that cannot be made fails here, not on the first write.
    this.bridge.call('collections');
  }

  capabilities(): Capabilities { return this.caps; }
  get(collection: string, key: string): Json | undefined {
    const r = this.bridge.call<{ found: boolean; value?: Json }>('get', checkName('collection', collection), checkName('key', key));
    return r.found ? (r.value as Json) : undefined;
  }
  put(collection: string, key: string, value: Json): void {
    refuseSecrets(collection, key, value);
    this.bridge.call('put', checkName('collection', collection), checkName('key', key), JSON.stringify(value));
  }
  delete(collection: string, key: string): boolean { return this.bridge.call<boolean>('delete', checkName('collection', collection), checkName('key', key)); }
  keys(collection: string, prefix = ''): string[] { return this.bridge.call<string[]>('keys', checkName('collection', collection)).filter((k) => k.startsWith(prefix)); }
  collections(): string[] { return this.bridge.call<string[]>('collections'); }

  /** PostgreSQL: all or nothing. MongoDB without a replica set has no transactions, so writes are applied one by one. */
  transaction<T>(fn: (tx: Storage) => T): T {
    if (this.depth > 0 || this.caps.transactions === 'none') return fn(this);
    this.bridge.call('begin');
    this.depth = 1;
    try {
      const out = fn(this);
      this.bridge.call('commit');
      return out;
    } catch (err) {
      this.bridge.call('rollback');
      throw err;
    } finally { this.depth = 0; }
  }
  close(): void { this.bridge.close(); }
}
