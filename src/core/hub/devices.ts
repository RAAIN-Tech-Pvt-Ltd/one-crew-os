/**
 * Paired phones (#261, route A, stage 2). A person signed in on a computer asks the hub for a pairing code; it lasts
 * five minutes and works once. The phone sends the code and gets a device session of its own: 30 days at most, kept by
 * the hub only as a hash, and good only for what the phone is for (the person's Inbox, briefings, roles and, in later
 * stages, decisions and automations), never for reports, the company view or pairing another phone.
 *
 * Every use reads the registry again, so offboarding someone ends their phones at once, as it ends their sessions.
 * `revokeDevice` ends one phone at once; the person can revoke their own, and a company owner or system administrator
 * anyone's.
 */
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { join } from 'node:path';
import { resolve as resolvePerson, type Resolved } from '../company/people.ts';
import { readJson, writeJsonAtomic } from '../state.ts';

export const PAIR_CODE_MS = 5 * 60_000;
export const DEVICE_MAX_MS = 30 * 24 * 3_600_000;
/** No 0/O, 1/I/L: a code read off one screen and typed on another. 8 of 31 letters is about 40 bits. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;

export interface PairCode { hash: string; employee: string; githubId: number; created: number }
export interface Device { id: string; hash: string; employee: string; githubId: number; name: string; created: number; seen: number; from?: string; /** `posts` is a computer that publishes company posts, not a phone. */ for?: 'posts' }
interface Store { version: 1; codes: PairCode[]; devices: Device[] }

export const devicesFile = (home: string): string => join(home, 'hub', 'devices.json');
const hashOf = (v: string): string => createHash('sha256').update(v).digest('hex');
const read = (file: string): Store => { const s = readJson<Partial<Store>>(file, {}); return { version: 1, codes: s.codes ?? [], devices: s.devices ?? [] }; };
const write = (file: string, s: Store): void => writeJsonAtomic(file, s, 0o600);
const codeLive = (c: PairCode, now: number): boolean => now - c.created < PAIR_CODE_MS;
const deviceLive = (d: Device, now: number): boolean => now - d.created < DEVICE_MAX_MS;

/** Upper case, letters and digits only: "abcd-2345" and "ABCD 2345" are the same code. */
export const normalizeCode = (code: string): string => code.toUpperCase().replace(/[^A-Z0-9]/g, '');
const shown = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`;

/** A phone's own name, as the person gave it: one line of plain text, 40 characters at most. */
export function deviceName(v: unknown): string {
  const s = String(v ?? '').replace(/[^\p{L}\p{N} ._'()-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  return s || 'phone';
}

/** A new pairing code for this person; any earlier code of theirs stops working. Shown as XXXX-XXXX. */
export function createPairCode(file: string, who: Resolved, now = Date.now()): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  const s = read(file);
  s.codes = s.codes.filter((c) => codeLive(c, now) && c.employee !== who.employee.id);
  s.codes.push({ hash: hashOf(code), employee: who.employee.id, githubId: who.employee.githubId, created: now });
  write(file, s);
  return shown(code);
}

/** Turns a live code into a device session, once. The token is what the phone keeps; the hub keeps only its hash. */
export function claimPairCode(file: string, root: string, code: string, name: unknown, now = Date.now(), from?: string): { token: string; device: Omit<Device, 'hash'>; person: Resolved } {
  const c = normalizeCode(code);
  if (c.length !== CODE_LENGTH) throw new Error('that is not a pairing code');
  const s = read(file);
  s.codes = s.codes.filter((x) => codeLive(x, now));
  const found = s.codes.find((x) => x.hash === hashOf(c));
  if (!found) { write(file, s); throw new Error('that code is not valid; it may have expired or been used. Ask for a new one with onecrew hub pair'); }
  s.codes = s.codes.filter((x) => x !== found);
  const person = resolvePerson(root, found.githubId);
  if (!person || person.employee.status !== 'active' || person.employee.id !== found.employee) { write(file, s); throw new Error('that code belongs to someone who is no longer an active employee'); }
  const token = randomBytes(32).toString('base64url');
  const device: Device = { id: `p-${randomBytes(4).toString('hex')}`, hash: hashOf(token), employee: found.employee, githubId: found.githubId, name: deviceName(name), created: now, seen: now, ...(from ? { from: from.slice(0, 80) } : {}) };
  s.devices = s.devices.filter((d) => deviceLive(d, now));
  s.devices.push(device);
  write(file, s);
  const { hash: _h, ...shownDevice } = device;
  return { token, device: shownDevice, person };
}

/**
 * A key for a computer that publishes company posts while nobody is signed in on it. Good for posts and their pictures
 * only, 30 days at most, one per computer, and in the same list as the phones, so it is revoked the same way.
 */
export function postsKey(file: string, who: Resolved, name: unknown, now = Date.now(), from?: string): string {
  const s = read(file), token = randomBytes(32).toString('base64url'), called = `posts on ${deviceName(name)}`;
  s.devices = s.devices.filter((d) => deviceLive(d, now) && !(d.for === 'posts' && d.employee === who.employee.id && d.name === called));
  s.devices.push({ id: `c-${randomBytes(4).toString('hex')}`, hash: hashOf(token), employee: who.employee.id, githubId: who.employee.githubId, name: called, created: now, seen: now, for: 'posts', ...(from ? { from: from.slice(0, 60) } : {}) });
  write(file, s);
  return token;
}

/** A key for posts is never a phone, and a phone never a key for posts: each caller says which it takes. The person and phone behind a device token, still active in the registry, or undefined. Dead entries are dropped. */
export function checkDevice(file: string, root: string, token: string | undefined, now = Date.now(), as?: 'posts'): { person: Resolved; device: Omit<Device, 'hash'> } | undefined {
  if (!token || token.length > 100) return undefined;
  const s = read(file);
  const h = hashOf(token);
  const found = s.devices.find((d) => d.hash === h);
  if (!found || found.for !== as) return undefined;
  const person = deviceLive(found, now) ? resolvePerson(root, found.githubId) : undefined;
  if (!person || person.employee.status !== 'active' || person.employee.id !== found.employee) {
    s.devices = s.devices.filter((d) => d.hash !== h);
    write(file, s);
    return undefined;
  }
  found.seen = now;
  write(file, s);
  const { hash: _h, ...device } = found;
  return { person, device };
}

/** Live phones, one person's or everyone's, without their hashes. */
export function listDevices(file: string, employee?: string, now = Date.now()): Omit<Device, 'hash'>[] {
  return read(file).devices.filter((d) => deviceLive(d, now) && (!employee || d.employee === employee)).map(({ hash: _h, ...rest }) => rest);
}

const ADMIN = new Set(['company_owner', 'system_administrator']);

/** Ends one phone at once. The person may revoke their own; a company owner or system administrator anyone's. */
export function revokeDevice(file: string, by: Resolved, id: string): Omit<Device, 'hash'> {
  const s = read(file);
  const d = s.devices.find((x) => x.id === id);
  if (!d) throw new Error(`no paired phone ${id}`);
  if (d.employee !== by.employee.id && !ADMIN.has(by.authority)) throw new Error('refused: revoking someone else\'s phone takes a company owner or system administrator');
  s.devices = s.devices.filter((x) => x !== d);
  write(file, s);
  const { hash: _h, ...rest } = d;
  return rest;
}

/** Ends the phone that holds this token: a phone signing itself out. */
export function endDevice(file: string, token: string): boolean {
  const s = read(file);
  const before = s.devices.length;
  s.devices = s.devices.filter((d) => d.hash !== hashOf(token));
  write(file, s);
  return s.devices.length < before;
}
