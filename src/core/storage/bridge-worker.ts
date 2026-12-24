/** The thread that holds a database driver for SyncBridge. The drivers (`pg`, `mongodb`) load here, only when asked for. */
import { workerData } from 'node:worker_threads';

interface Driver {
  get(c: string, k: string): Promise<{ found: boolean; value?: unknown }>;
  put(c: string, k: string, json: string): Promise<null>;
  delete(c: string, k: string): Promise<boolean>;
  keys(c: string): Promise<string[]>;
  collections(): Promise<string[]>;
  begin(): Promise<null>;
  commit(): Promise<null>;
  rollback(): Promise<null>;
  close(): Promise<null>;
}

const missing = (name: string): Error => new Error(`the ${name} adapter needs the '${name}' package: run npm install ${name}`);

async function postgres(url: string): Promise<Driver> {
  const pg = await import('pg').catch(() => { throw missing('pg'); });
  const client = new pg.default.Client({ connectionString: url });
  await client.connect();
  await client.query('CREATE TABLE IF NOT EXISTS onecrew_kv (collection text NOT NULL, key text NOT NULL, value jsonb NOT NULL, PRIMARY KEY (collection, key))');
  return {
    get: async (c, k) => { const r = await client.query('SELECT value FROM onecrew_kv WHERE collection = $1 AND key = $2', [c, k]); return r.rows.length ? { found: true, value: r.rows[0].value } : { found: false }; },
    put: async (c, k, json) => { await client.query('INSERT INTO onecrew_kv (collection, key, value) VALUES ($1, $2, $3::jsonb) ON CONFLICT (collection, key) DO UPDATE SET value = excluded.value', [c, k, json]); return null; },
    delete: async (c, k) => (await client.query('DELETE FROM onecrew_kv WHERE collection = $1 AND key = $2', [c, k])).rowCount! > 0,
    keys: async (c) => (await client.query('SELECT key FROM onecrew_kv WHERE collection = $1 ORDER BY key COLLATE "C"', [c])).rows.map((r) => r.key as string),
    collections: async () => (await client.query('SELECT collection FROM onecrew_kv GROUP BY collection ORDER BY collection COLLATE "C"')).rows.map((r) => r.collection as string),
    begin: async () => { await client.query('BEGIN'); return null; },
    commit: async () => { await client.query('COMMIT'); return null; },
    rollback: async () => { await client.query('ROLLBACK'); return null; },
    close: async () => { await client.end(); return null; },
  };
}

async function mongodb(url: string): Promise<Driver> {
  const mongo = await import('mongodb').catch(() => { throw missing('mongodb'); });
  const client = new mongo.MongoClient(url, { serverSelectionTimeoutMS: 10_000 });
  await client.connect();
  const col = client.db().collection<{ _id: { c: string; k: string }; value: string }>('onecrew_kv');
  return {
    get: async (c, k) => { const d = await col.findOne({ _id: { c, k } }); return d ? { found: true, value: JSON.parse(d.value) } : { found: false }; },
    put: async (c, k, json) => { await col.replaceOne({ _id: { c, k } }, { value: json }, { upsert: true }); return null; },
    delete: async (c, k) => (await col.deleteOne({ _id: { c, k } })).deletedCount > 0,
    keys: async (c) => (await col.find({ '_id.c': c }, { projection: { _id: 1 } }).toArray()).map((d) => d._id.k).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    collections: async () => ((await col.distinct('_id.c')) as string[]).sort(),
    begin: async () => null,
    commit: async () => null,
    rollback: async () => null,
    close: async () => { await client.close(); return null; },
  };
}

const { kind, url, port, flag } = workerData as { kind: 'postgres' | 'mongodb'; url: string; port: MessagePort; flag: Int32Array };
const ready = (kind === 'postgres' ? postgres(url) : mongodb(url));
ready.catch(() => undefined);

const { parentPort } = await import('node:worker_threads');
parentPort!.on('message', async (m: { op: keyof Driver; args: never[] }) => {
  let reply: { ok: true; value: unknown } | { ok: false; error: string };
  try {
    const d = await ready;
    reply = { ok: true, value: await (d[m.op] as (...a: unknown[]) => Promise<unknown>)(...m.args) };
  } catch (e) { reply = { ok: false, error: (e as Error).message }; }
  port.postMessage(reply);
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
});
