import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { withLock } from './lock.ts';

/**
 * A file the program can do without, such as a cache or the last run's times: missing or damaged gives `fallback`. What
 * a person set or cannot get back is read with `readRecord`, which stops instead.
 */
export function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

/**
 * A file people keep, such as their settings or a company record: missing gives `fallback`, and one that is there but
 * cannot be read (a merge left half done, a slip in an edit) stops here. Read as missing, it would loosen the rules it
 * holds, and the next save would write over it.
 */
export function readRecord<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch (err) {
    throw new Error(`refused: ${path} cannot be read, so nothing goes by it or changes it: ${(err as Error).message}. Fix it, or put back its last good copy`);
  }
}

/** Renames over the target. Windows can refuse while another process reads it, so that is retried briefly. */
export function replaceFile(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      if (attempt >= 8) throw err;
      const until = Date.now() + 10 * (attempt + 1);
      while (Date.now() < until) { /* spin */ }
    }
  }
}

/** A file about to be written over that cannot be read is moved to `<path>.damaged`, so what was in it can still be got back. */
function keepDamaged(path: string): void {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch { return; }
  try { JSON.parse(text); } catch { replaceFile(path, `${path}.damaged`); }
}

/** Written whole (a temporary file, then a rename). `mode` sets the file's permissions, for a file only its owner may read (0o600). */
export function writeJsonAtomic(path: string, value: unknown, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  keepDamaged(path);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), mode === undefined ? undefined : { mode });
  replaceFile(tmp, path);
}

/**
 * Reads a record, changes it and saves it while no other process can, so two commands at once both count. `change`
 * returns the new value, or changes the one it is given. Returns what was saved.
 */
export function updateJson<T>(path: string, fallback: T, change: (value: T) => T | void, mode?: number): T {
  return withLock(`${path}.lock`, () => {
    const value = readRecord(path, fallback);
    const next = change(value) ?? value;
    writeJsonAtomic(path, next, mode);
    return next;
  });
}
