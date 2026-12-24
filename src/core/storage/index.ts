import { join } from 'node:path';
import { FileStorage } from './file.ts';
import { SqliteStorage } from './sqlite.ts';
import { connectionUrl, RemoteStorage } from './remote.ts';
import type { Json, SecretProvider, Storage } from './types.ts';

export * from './types.ts';

/** Reads credentials from the environment only. A provider backed by an operating system store implements the same interface. */
export class EnvSecrets implements SecretProvider {
  readonly id = 'environment';
  private readonly env: NodeJS.ProcessEnv;
  constructor(env: NodeJS.ProcessEnv = process.env) { this.env = env; }
  get(name: string): string | undefined { return this.env[name]; }
}

/**
 * Opens an adapter from a spec: `files:<folder>` (the default), `sqlite:<file>`, `postgres:<url>` or `mongodb:<url>`.
 * The last two need their driver package (`pg`, `mongodb`), and a URL holding a password is refused: use `env:<NAME>`.
 */
/** `env` is where an `env:<NAME>` connection string is looked up; the process environment unless given. */
export function openStorage(spec: string, defaultFolder: string, env: NodeJS.ProcessEnv = process.env): Storage {
  const [kind, ...rest] = spec.split(':');
  const target = rest.join(':');
  if (kind === 'files') return new FileStorage(target || defaultFolder);
  if (kind === 'sqlite') return new SqliteStorage(target || join(defaultFolder, 'onecrew.sqlite'));
  if (kind === 'postgres' || kind === 'postgresql') return new RemoteStorage('postgres', connectionUrl(target, env));
  if (kind === 'mongodb') return new RemoteStorage('mongodb', connectionUrl(target, env));
  throw new Error(`unknown storage '${spec}'. Use files:<folder>, sqlite:<file>, postgres:<url> or mongodb:<url>`);
}

/**
 * Whether two stored values are the same. Object keys are compared without their order, because PostgreSQL's jsonb
 * keeps keys in its own order, so a value read back can list them differently from how it was written.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(b)) return false;
  const ka = Object.keys(a); const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

export interface CopyReport { collections: Record<string, number>; total: number }

/** Copies every key from one adapter to another inside one transaction on the target, then checks the counts match. */
export function copyStorage(from: Storage, to: Storage): CopyReport {
  const collections: Record<string, number> = {};
  to.transaction((tx) => {
    for (const c of from.collections()) {
      for (const k of from.keys(c)) tx.put(c, k, from.get(c, k) as Json);
    }
  });
  let total = 0;
  for (const c of from.collections()) {
    const n = from.keys(c).length;
    const got = to.keys(c).length;
    if (got < n) throw new Error(`migration check failed for ${c}: ${n} in the source, ${got} in the target`);
    for (const k of from.keys(c)) if (!sameValue(from.get(c, k), to.get(c, k))) throw new Error(`migration check failed for ${c}/${k}: the value differs after copying`);
    collections[c] = n;
    total += n;
  }
  return { collections, total };
}
