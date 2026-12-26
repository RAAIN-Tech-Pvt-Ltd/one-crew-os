/**
 * One writer at a time for a file that several processes change: a lock file beside it, held for the milliseconds a
 * read, change and write take. A lock whose holder is gone is taken over, by one waiter only.
 */
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const held = new Map<string, number>();
const HOLD_MS = 30_000, UNWRITTEN_MS = 2000;

function sleep(ms: number): void { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** Whether the lock's holder is gone. A holder that has made the file and not yet written it is not. */
function leftOver(lock: string): boolean {
  try {
    const by = JSON.parse(readFileSync(lock, 'utf8')) as { pid: number; at: number };
    return !alive(by.pid) || Date.now() - by.at > HOLD_MS;
  } catch {
    try { return Date.now() - statSync(lock).mtimeMs > UNWRITTEN_MS; } catch { return false; }
  }
}

/** Creates the file unless it is there. Windows answers EPERM while the last holder's file is still being deleted. */
function claim(lock: string): boolean {
  try {
    writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx', mode: 0o600 });
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EEXIST' || (code === 'EPERM' && process.platform === 'win32')) return false;
    throw err;
  }
}

/** Removes a left-over lock. Two waiters that both see one never both remove it: the second would remove the first's new lock. */
function clear(lock: string): void {
  const turn = `${lock}.clear`;
  if (!claim(turn)) { if (leftOver(turn)) rmSync(turn, { force: true }); return; }
  try { if (leftOver(lock)) rmSync(lock, { force: true }); } finally { rmSync(turn, { force: true }); }
}

export interface LockOptions {
  /** How long to wait for another holder. */
  waitMs?: number;
  /** What to say when the wait is over. */
  busy?: () => Error;
}

/** Runs `fn` while holding `lock`. A caller that already holds it goes straight through. */
export function withLock<T>(lock: string, fn: () => T, o: LockOptions = {}): T {
  const depth = held.get(lock) ?? 0;
  if (!depth) {
    mkdirSync(dirname(lock), { recursive: true });
    const until = Date.now() + (o.waitMs ?? 10_000);
    while (!claim(lock)) {
      if (leftOver(lock)) { clear(lock); continue; }
      if (Date.now() > until) throw o.busy?.() ?? new Error(`${lock.replace(/\.lock$/, '')} is being changed by another process; try again in a moment`);
      sleep(15);
    }
  }
  held.set(lock, depth + 1);
  try { return fn(); } finally {
    if (depth) held.set(lock, depth); else { held.delete(lock); rmSync(lock, { force: true }); }
  }
}
