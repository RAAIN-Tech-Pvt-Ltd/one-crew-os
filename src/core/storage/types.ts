/**
 * Storage behind a port. Repository files are the default; a database is optional and never required. A value is JSON,
 * a collection is a named group of keys, and a key is a short name. Secrets are refused at the boundary, so no adapter
 * can be made to hold one.
 */
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

export interface Capabilities {
  /** `none`: single writes only. `serialized`: one writer at a time, no rollback. `atomic`: all or nothing. */
  transactions: 'none' | 'serialized' | 'atomic';
  /** Several processes may write at once without losing a write. */
  concurrentWriters: boolean;
  /** `none`: lookup by key and prefix only. `sql`: the adapter can also be queried in its own language. */
  query: 'none' | 'sql';
}

export interface Storage {
  readonly id: string;
  capabilities(): Capabilities;
  get(collection: string, key: string): Json | undefined;
  put(collection: string, key: string, value: Json): void;
  /** Returns whether the key existed. */
  delete(collection: string, key: string): boolean;
  /** Keys in a collection, sorted, optionally only those starting with `prefix`. */
  keys(collection: string, prefix?: string): string[];
  collections(): string[];
  /** Runs `fn` as one unit: serialized or atomic per `capabilities().transactions`. */
  transaction<T>(fn: (tx: Storage) => T): T;
  close(): void;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** A name is safe to use as a file name and as a key: no separators, no leading dot, no traversal. */
export function checkName(kind: 'collection' | 'key', name: string): string {
  if (!NAME.test(name) || name.includes('..')) throw new Error(`invalid ${kind} '${name}': use letters, digits, dot, dash and underscore, up to 128 characters, starting with a letter or digit`);
  return name;
}

/** A secret provider keeps credentials in the provider's or the operating system's store, never in Storage. */
export interface SecretProvider {
  readonly id: string;
  get(name: string): string | undefined;
}
/** A provider that can also keep a secret, for credentials OneCrew OS is given and has to renew. */
export interface SecretStore extends SecretProvider {
  /** Keeps it, or throws: a secret that was not kept never looks as if it was. */
  set(name: string, value: string): void;
  delete(name: string): void;
}
