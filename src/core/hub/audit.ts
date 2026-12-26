/**
 * The hub's audit trail: one append-only line per sign-in, view, approval or setting change,
 * saying who, what, which scope, when, from where and the outcome. Each line carries the hash of the line before it,
 * so a removed or edited line shows when the trail is checked. It is never rewritten, only appended to.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { redact } from '../agentops/failures.ts';
import { withLock } from '../lock.ts';
import { dataHome } from '../paths.ts';

export interface AuditInput { who: string; what: string; scope: string; outcome: 'ok' | 'refused' | 'failed'; from?: string; detail?: string }
export interface AuditEntry extends AuditInput { seq: number; at: string; prev: string; hash: string }

export const GENESIS = '0'.repeat(64);
export const auditFile = (home: string = dataHome()): string => join(home, 'hub', 'audit.jsonl');
/**
 * The person's own computer keeps a second trail of what it did for their phone (stage 6): each pairing code it
 * asked for, each phone it revoked, and each answer and change it carried out, refused or found stale. Same chain, so
 * the hub's trail and this one can be held against each other. A separate file, so a computer that also runs the hub
 * never mixes the two.
 */
export const phoneAuditFile = (home: string = dataHome()): string => join(home, 'hub', 'phone-audit.jsonl');
/** How an outcome from the phone's pending work reads in the trail: a stale answer or change was refused by the computer. */
export const auditOutcome = (o: string): AuditInput['outcome'] => (o === 'applied' ? 'ok' : o === 'failed' ? 'failed' : 'refused');

const clip = (s: string | undefined, n: number): string | undefined => (s === undefined ? undefined : s.replace(/[\r\n]+/g, ' ').slice(0, n));
const hashOf = (e: Omit<AuditEntry, 'hash'>): string =>
  createHash('sha256').update(JSON.stringify([e.seq, e.at, e.prev, e.who, e.what, e.scope, e.outcome, e.from ?? null, e.detail ?? null])).digest('hex');

function lines(file: string): string[] {
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
}

/** The trail's last line, read from its end, so an entry costs the same however long the trail is. */
function lastLine(file: string): string | undefined {
  if (!existsSync(file)) return undefined;
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    for (let take = Math.min(size, 4096); ; take = Math.min(size, take * 4)) {
      const b = Buffer.alloc(take);
      readSync(fd, b, 0, take, size - take);
      const text = b.toString('utf8').trimEnd(), at = text.lastIndexOf('\n');
      if (at >= 0 || take === size) return text.slice(at + 1) || undefined;
    }
  } finally { closeSync(fd); }
}

export function appendAudit(file: string, i: AuditInput, now = Date.now()): AuditEntry {
  return withLock(`${file}.lock`, () => {
    const line = lastLine(file);
    const last = line ? (JSON.parse(line) as AuditEntry) : undefined;
    const base = {
      seq: (last?.seq ?? 0) + 1,
      at: new Date(now).toISOString(),
      prev: last?.hash ?? GENESIS,
      who: clip(i.who, 80)!, what: clip(i.what, 80)!, scope: clip(i.scope, 120)!, outcome: i.outcome,
      // Credentials are removed before clipping, so a cut can never leave part of one behind; the trail is
      // append-only, so a secret written here could never be taken out.
      ...(i.from ? { from: clip(redact(i.from), 80)! } : {}),
      ...(i.detail ? { detail: clip(redact(i.detail), 300)! } : {}),
    };
    const entry: AuditEntry = { ...base, hash: hashOf(base) };
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    return entry;
  });
}

export interface AuditCheck { ok: boolean; entries: number; problem?: string }

/** Walks the chain: every line parses, numbers follow on, each names the hash before it, and each hash matches its line. */
export function verifyAudit(file: string): AuditCheck {
  const all = lines(file);
  let prev = GENESIS;
  for (let n = 0; n < all.length; n += 1) {
    let e: AuditEntry;
    try { e = JSON.parse(all[n]!) as AuditEntry; } catch { return { ok: false, entries: all.length, problem: `line ${n + 1} is not readable` }; }
    if (e.seq !== n + 1) return { ok: false, entries: all.length, problem: `line ${n + 1} is entry ${e.seq}: an entry is missing or moved` };
    if (e.prev !== prev) return { ok: false, entries: all.length, problem: `entry ${e.seq} does not follow the one before it` };
    const { hash, ...rest } = e;
    if (hashOf(rest) !== hash) return { ok: false, entries: all.length, problem: `entry ${e.seq} was changed after it was written` };
    prev = hash;
  }
  return { ok: true, entries: all.length };
}

export function readAudit(file: string): AuditEntry[] {
  return lines(file).map((l) => JSON.parse(l) as AuditEntry);
}
