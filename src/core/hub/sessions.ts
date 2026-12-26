/**
 * Hub sessions (ADR 0013, decision 2): 8 hours at most and 30 minutes idle. The session id is a random 32 bytes the
 * holder keeps; the hub stores only its hash, so a copy of the store opens nothing. Every check reads the registry
 * again, so offboarding someone ends their sessions at once. Sign-in attempts are limited per address.
 */
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { resolve as resolvePerson, type Resolved } from '../company/people.ts';
import { dataHome } from '../paths.ts';
import { readJson, writeJsonAtomic } from '../state.ts';

export const SESSION_MAX_MS = 8 * 3_600_000;
export const SESSION_IDLE_MS = 30 * 60_000;
export const COOKIE_NAME = '__Host-onecrew-hub';

export interface Session { hash: string; employee: string; githubId: number; created: number; seen: number; from?: string }
interface Store { version: 1; sessions: Session[] }

export const sessionsFile = (home: string = dataHome()): string => join(home, 'hub', 'sessions.json');
const hashOf = (id: string): string => createHash('sha256').update(id).digest('hex');
const read = (file: string): Store => ({ version: 1, sessions: readJson<Partial<Store>>(file, {}).sessions ?? [] });
const live = (s: Session, now: number): boolean => now - s.created < SESSION_MAX_MS && now - s.seen < SESSION_IDLE_MS;

/** Starts a session for a signed-in employee and returns the id the holder keeps. Expired sessions are dropped on the way. */
export function createSession(file: string, who: Resolved, now = Date.now(), from?: string): string {
  const id = randomBytes(32).toString('base64url');
  const s = read(file);
  s.sessions = s.sessions.filter((x) => live(x, now));
  s.sessions.push({ hash: hashOf(id), employee: who.employee.id, githubId: who.employee.githubId, created: now, seen: now, ...(from ? { from: from.slice(0, 80) } : {}) });
  writeJsonAtomic(file, s, 0o600);
  return id;
}

/** The person behind a session id, still active in the registry, or undefined. A live check moves the idle clock. */
export function checkSession(file: string, root: string, id: string | undefined, now = Date.now()): Resolved | undefined {
  if (!id || id.length > 100) return undefined;
  const s = read(file);
  const h = hashOf(id);
  const found = s.sessions.find((x) => x.hash === h);
  if (!found) return undefined;
  const person = live(found, now) ? resolvePerson(root, found.githubId) : undefined;
  if (!person || person.employee.status !== 'active' || person.employee.id !== found.employee) {
    s.sessions = s.sessions.filter((x) => x.hash !== h);
    writeJsonAtomic(file, s, 0o600);
    return undefined;
  }
  found.seen = now;
  writeJsonAtomic(file, s, 0o600);
  return person;
}

/** When a live session was signed in, for what needs a recent sign-in. Moves no clock. */
export function sessionStart(file: string, id: string, now = Date.now()): number | undefined {
  const h = hashOf(id);
  return read(file).sessions.find((x) => x.hash === h && live(x, now))?.created;
}

/** Whose live session this is. Moves no clock. */
export function sessionPerson(file: string, id: string, now = Date.now()): string | undefined {
  const h = hashOf(id);
  return read(file).sessions.find((x) => x.hash === h && live(x, now))?.employee;
}

export function endSession(file: string, id: string): boolean {
  const s = read(file);
  const before = s.sessions.length;
  s.sessions = s.sessions.filter((x) => x.hash !== hashOf(id));
  writeJsonAtomic(file, s, 0o600);
  return s.sessions.length < before;
}

/** Ends every session of one employee; the number ended. */
export function endSessionsOf(file: string, employee: string): number {
  const s = read(file);
  const before = s.sessions.length;
  s.sessions = s.sessions.filter((x) => x.employee !== employee);
  writeJsonAtomic(file, s, 0o600);
  return before - s.sessions.length;
}

export function liveSessions(file: string, now = Date.now()): Omit<Session, 'hash'>[] {
  return read(file).sessions.filter((x) => live(x, now)).map(({ hash: _h, ...rest }) => rest);
}

/** The cookie a network listener sets: only over TLS, never readable by scripts, never sent from another site. */
export const sessionCookie = (id: string): string => `${COOKIE_NAME}=${id}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MAX_MS / 1000}`;

/** Whether a state-changing request comes from the hub's own pages: its Origin, or failing that its Referer, is the hub's origin. */
export function sameOrigin(headers: Record<string, string | string[] | undefined>, origin: string): boolean {
  const o = headers.origin ?? headers.referer;
  const v = Array.isArray(o) ? o[0] : o;
  if (!v) return false;
  try { return new URL(v).origin === new URL(origin).origin; } catch { return false; }
}

/** At most `limit` attempts per key in a sliding window: sign-in, per address. */
export class RateLimit {
  private hits = new Map<string, number[]>();
  private readonly limit: number;
  private readonly windowMs: number;
  constructor(limit = 5, windowMs = 60_000) { this.limit = limit; this.windowMs = windowMs; }
  allow(key: string, now = Date.now()): boolean {
    // Whoever asks from many addresses must not fill the memory with them.
    if (this.hits.size > 10_000) for (const [k, at] of this.hits) if (now - at.at(-1)! >= this.windowMs) this.hits.delete(k);
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.limit) { this.hits.set(key, recent); return false; }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}
