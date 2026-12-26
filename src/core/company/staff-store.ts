/**
 * The company server's own store for staff records: who works here, their roles, approvals and what they may open. It is
 * outside every repository, readable by the server's account alone, and each change is kept with who made it and when.
 * Hours and leave were never in a repository and stay in their database beside it.
 */
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { writeJsonAtomic } from '../state.ts';
import { companyHome, STAFF, staffApart, staffFolder, staffMark } from './home.ts';

const hash = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const inRepository = (root: string): string[] => STAFF.filter((n) => existsSync(join(companyHome(root), '.onecrew', 'company', n)));

function open(root: string): DatabaseSync {
  const { DatabaseSync: Database } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  mkdirSync(staffFolder(root), { recursive: true, mode: 0o700 });
  const db = new Database(join(staffFolder(root), 'history.sqlite'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS changes (seq INTEGER PRIMARY KEY, at TEXT NOT NULL, by TEXT NOT NULL, name TEXT NOT NULL, what TEXT NOT NULL, hash TEXT NOT NULL, body TEXT NOT NULL)');
  return db;
}

export interface StaffState { apart: boolean; /** The records that would leave the repository. */ files: string[]; changes: number; last?: { at: string; by: string; what: string } }
export function staffState(root: string): StaffState {
  if (!staffApart(root)) return { apart: false, files: inRepository(root), changes: 0 };
  const db = open(root);
  try {
    const n = Number((db.prepare('SELECT count(*) AS n FROM changes').get() as { n: number }).n), last = db.prepare('SELECT at, by, what FROM changes ORDER BY seq DESC LIMIT 1').get() as { at: string; by: string; what: string } | undefined;
    // A record that came back to the repository in someone's push decides nothing here; it is named so it can be removed.
    return { apart: true, files: inRepository(root), changes: n, ...(last ? { last: { ...last } } : {}) };
  } finally { db.close(); }
}

/** Keeps the records as they are now, when they differ from the last time. */
export function noteStaff(root: string, by: string, what: string, now = Date.now()): number {
  if (!staffApart(root)) return 0;
  const db = open(root);
  try {
    let n = 0;
    for (const name of STAFF) {
      const f = join(staffFolder(root), name);
      if (!existsSync(f)) continue;
      const body = readFileSync(f), h = hash(body), had = db.prepare('SELECT hash FROM changes WHERE name = ? ORDER BY seq DESC LIMIT 1').get(name) as { hash: string } | undefined;
      if (had?.hash === h) continue;
      db.prepare('INSERT INTO changes (at, by, name, what, hash, body) VALUES (?, ?, ?, ?, ?, ?)').run(new Date(now).toISOString(), by, name, what.slice(0, 300), h, body.toString('utf8'));
      n++;
    }
    return n;
  } finally { db.close(); }
}

export function staffChanges(root: string, most = 50): { at: string; by: string; what: string; name: string }[] {
  if (!staffApart(root)) return [];
  const db = open(root);
  try { return (db.prepare('SELECT at, by, what, name FROM changes ORDER BY seq DESC LIMIT ?').all(most) as { at: string; by: string; what: string; name: string }[]).map((r) => ({ ...r })); } finally { db.close(); }
}

/**
 * Takes the staff records out of the repository into the store. Every file is written and read back first; the mark that
 * makes the store count comes after that, and only then are the copies in the repository removed.
 */
export function moveStaff(root: string, by: string, now = Date.now()): string[] {
  if (staffApart(root)) {
    const left = inRepository(root);
    for (const n of left) rmSync(join(companyHome(root), '.onecrew', 'company', n));
    return left;
  }
  const names = inRepository(root), to = staffFolder(root);
  if (!names.includes('employees.json')) throw new Error('there are no staff records in the company repository to move');
  mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const n of names) {
    const from = join(companyHome(root), '.onecrew', 'company', n), at = join(to, n);
    copyFileSync(from, at);
    chmodSync(at, 0o600);
    if (hash(readFileSync(at)) !== hash(readFileSync(from))) throw new Error(`${n} reads back differently, so nothing was moved`);
  }
  writeJsonAtomic(staffMark(root), { version: 1, at: new Date(now).toISOString(), by }, 0o600);
  noteStaff(root, by, 'Moved from the company repository', now);
  for (const n of names) rmSync(join(companyHome(root), '.onecrew', 'company', n));
  return names;
}
