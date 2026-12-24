import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** A small JSON file written atomically (temp file, then rename). Replaced by SQLite when tasks and workflows arrive. */
export function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return fallback;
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

/** `mode` sets the file's permissions, for a file only its owner may read (0o600). */
export function writeJsonAtomic(path: string, value: unknown, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), mode === undefined ? undefined : { mode });
  replaceFile(tmp, path);
}
