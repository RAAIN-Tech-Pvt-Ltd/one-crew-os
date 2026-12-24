/**
 * Moving a person's state to another computer by file. The archive holds what belongs to the person, not to a
 * repository: settings, agent accounts (names and limits, never a token), the usage ledger, run and approval history.
 * It is versioned and checksummed, may be encrypted with a passphrase, and is refused whole if anything in it looks
 * like a secret, is damaged, or is newer than this build understands. Importing first makes a plan; nothing is written
 * until the whole plan is sound, and a setting that differs is never overwritten unless the person chose how.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, sep } from 'node:path';
import { findSecrets } from '../standards/checks.ts';

export const FORMAT = 'onecrew-sync';
export const VERSION = 1;

export interface Entry { path: string; kind: 'json' | 'jsonl'; text: string }
interface Payload { createdAt: number; entries: readonly Entry[] }
interface Envelope { format: typeof FORMAT; version: number; sha256: string; encrypted: boolean; payload?: string; salt?: string; iv?: string; tag?: string; data?: string }

/** The files that may travel, relative to the data home. Anything else is never read, and an archive naming another file is refused. */
const ALLOWED: { test: RegExp; kind: Entry['kind'] }[] = [
  { test: /^agentops\/settings\.json$/, kind: 'json' },
  { test: /^agentops\/accounts\.json$/, kind: 'json' },
  { test: /^agentops\/(audit|reliability|approvals)\.jsonl$/, kind: 'jsonl' },
  { test: /^agentops\/ledger\/[\w.-]+(\/[\w.-]+)*\.jsonl$/, kind: 'jsonl' },
  { test: /^(command-usage|style-told)\.json$/, kind: 'json' },
  // Personal rules: settled as one setting file, so a rule removed on one computer never comes back from another.
  { test: /^rules\.json$/, kind: 'json' },
  { test: /^schedules\/[\w.-]+\/(history|notices)\.jsonl$/, kind: 'jsonl' },
];
/** Files only their owner may read, kept that way when written here. */
const PRIVATE = new Set(['rules.json']);
const kindOf = (path: string): Entry['kind'] | undefined => ALLOWED.find((a) => a.test.test(path))?.kind;

const SECRET_KEY = /token|secret|password|passphrase|credential|api[-_]?key|private/i;

/** Removes any field that is named like a secret, at any depth; an account keeps its name and limits, never what signs it in. */
function withoutSecrets(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutSecrets);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => !SECRET_KEY.test(k)).map(([k, x]) => [k, withoutSecrets(x)]));
  return v;
}

/**
 * Puts back what `withoutSecrets` took out: `incoming` came from another device without its secret-named fields, so
 * each one this device has (matched by key, and list items by `id`) is kept. Taking another device's accounts never
 * signs this one out.
 */
function withSecretsOf(local: unknown, incoming: unknown): unknown {
  if (Array.isArray(local) && Array.isArray(incoming)) {
    const byId = new Map(local.filter((x) => x && typeof x === 'object' && 'id' in x).map((x) => [(x as { id: unknown }).id, x]));
    return incoming.map((x, i) => withSecretsOf(x && typeof x === 'object' && 'id' in x ? byId.get((x as { id: unknown }).id) : local[i], x));
  }
  if (local && incoming && typeof local === 'object' && typeof incoming === 'object' && !Array.isArray(local) && !Array.isArray(incoming)) {
    const l = local as Record<string, unknown>;
    const out: Record<string, unknown> = { ...(incoming as Record<string, unknown>) };
    for (const [k, v] of Object.entries(l)) {
      if (SECRET_KEY.test(k)) { if (!(k in out)) out[k] = v; } else if (k in out) out[k] = withSecretsOf(v, out[k]);
    }
    return out;
  }
  return incoming;
}

/** Files that travel without their secret-named fields, so this device's copy is compared the same way. */
const SANITIZED = new Set(['agentops/accounts.json', 'agentops/settings.json']);

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
}

/** What would travel from this data home. */
export function collect(home: string): Entry[] {
  const out: Entry[] = [];
  for (const file of walk(home)) {
    const path = relative(home, file).split(sep).join(posix.sep);
    const kind = kindOf(path);
    if (!kind) continue;
    const raw = readFileSync(file, 'utf8');
    const text = path === 'agentops/accounts.json' || path === 'agentops/settings.json' ? `${JSON.stringify(withoutSecrets(JSON.parse(raw)), null, 2)}\n` : raw;
    out.push({ path, kind, text });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const keyFrom = (pass: string, salt: Buffer): Buffer => scryptSync(pass, salt, 32);

/** Writes the archive text. Refuses to make one that holds something shaped like a secret. */
export function pack(entries: readonly Entry[], now: number, passphrase?: string): string {
  const leaks = entries.flatMap((e) => findSecrets(e.text).map((s) => `${e.path}: looks like a ${s}`));
  if (leaks.length) throw new Error(`the archive was not written: ${leaks.join('; ')}`);
  const payload = JSON.stringify({ createdAt: now, entries } satisfies Payload);
  const env: Envelope = { format: FORMAT, version: VERSION, sha256: sha(payload), encrypted: false };
  if (!passphrase) return JSON.stringify({ ...env, payload }, null, 2);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(passphrase, salt), iv);
  const data = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  return JSON.stringify({ ...env, encrypted: true, salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }, null, 2);
}

/** Reads an archive, or throws the reason it cannot be used. Nothing is written. */
export function unpack(text: string, passphrase?: string): Payload {
  let env: Envelope;
  try { env = JSON.parse(text) as Envelope; } catch { throw new Error('the file is not an onecrew archive: it is damaged or cut short'); }
  if (env?.format !== FORMAT) throw new Error('the file is not an onecrew archive');
  if (!Number.isInteger(env.version) || env.version > VERSION) throw new Error(`the archive is version ${env.version}; this build reads up to version ${VERSION}. Update onecrew to import it`);
  let payload: string;
  if (env.encrypted) {
    if (!passphrase) throw new Error('the archive is encrypted: give its passphrase');
    try {
      const decipher = createDecipheriv('aes-256-gcm', keyFrom(passphrase, Buffer.from(env.salt ?? '', 'base64')), Buffer.from(env.iv ?? '', 'base64'));
      decipher.setAuthTag(Buffer.from(env.tag ?? '', 'base64'));
      payload = Buffer.concat([decipher.update(Buffer.from(env.data ?? '', 'base64')), decipher.final()]).toString('utf8');
    } catch { throw new Error('the passphrase is wrong, or the archive is damaged'); }
  } else payload = env.payload ?? '';
  if (sha(payload) !== env.sha256) throw new Error('the archive fails its checksum: it is damaged or was changed');
  let parsed: Payload;
  try { parsed = JSON.parse(payload) as Payload; } catch { throw new Error('the archive holds unreadable content'); }
  for (const e of parsed.entries ?? []) {
    if (e.path.includes('..') || e.path.startsWith('/') || /^[a-z]:/i.test(e.path) || kindOf(e.path) !== e.kind) throw new Error(`the archive names a file it may not hold: ${e.path}`);
    if (findSecrets(e.text).length) throw new Error(`the archive holds something shaped like a secret in ${e.path}; it was not imported`);
  }
  return parsed;
}

export type Choice = 'keep' | 'take';
export interface PlanItem { path: string; action: 'add' | 'merge' | 'same' | 'conflict'; detail: string; write?: string; conflicts?: string[] }

const lines = (t: string): string[] => t.split('\n').filter((l) => l.trim());
const asJson = (t: string): unknown => { try { return JSON.parse(t) as unknown; } catch { return undefined; } };
const asObject = (t: string): Record<string, unknown> | undefined => { try { const v = JSON.parse(t) as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined; } catch { return undefined; } };

/** What importing would do to this data home. `choice` settles a differing setting; without it a conflict is listed and left alone. */
export function plan(home: string, payload: Payload, choice?: Choice): PlanItem[] {
  return payload.entries.map((e): PlanItem => {
    const file = join(home, ...e.path.split('/'));
    if (!existsSync(file)) return { path: e.path, action: 'add', detail: 'new on this device', write: e.text };
    const raw = readFileSync(file, 'utf8');
    const local = SANITIZED.has(e.path) ? asJson(raw) : undefined;
    // Compared as it would travel: a secret this device keeps is not a difference.
    const mine = local === undefined ? raw : `${JSON.stringify(withoutSecrets(local), null, 2)}\n`;
    const kept = (text: string): string => (local === undefined ? text : `${JSON.stringify(withSecretsOf(local, JSON.parse(text)), null, 2)}\n`);
    if (e.kind === 'jsonl') {
      const have = new Set(lines(mine));
      const added = lines(e.text).filter((l) => !have.has(l));
      return added.length ? { path: e.path, action: 'merge', detail: `${added.length} record(s) added; none removed`, write: `${[...lines(mine), ...added].join('\n')}\n` } : { path: e.path, action: 'same', detail: 'nothing new' };
    }
    if (mine.trim() === e.text.trim()) return { path: e.path, action: 'same', detail: 'identical' };
    const a = asObject(mine);
    const b = asObject(e.text);
    // A file that is not one object of settings (a list of accounts) is settled as a whole: it differs, so the person chooses.
    if (!a || !b) return choice ? { path: e.path, action: 'merge', detail: choice === 'take' ? 'taken from the file' : 'kept as here', ...(choice === 'take' ? { write: kept(e.text) } : {}) } : { path: e.path, action: 'conflict', detail: 'differs; choose keep or take', conflicts: [e.path] };
    const differ = Object.keys(b).filter((k) => k in a && JSON.stringify(a[k]) !== JSON.stringify(b[k]));
    const fresh = Object.keys(b).filter((k) => !(k in a));
    const merged = { ...a, ...Object.fromEntries(fresh.map((k) => [k, b[k]])), ...(choice === 'take' ? Object.fromEntries(differ.map((k) => [k, b[k]])) : {}) };
    if (differ.length && !choice) return { path: e.path, action: 'conflict', detail: `${differ.length} setting(s) differ: ${differ.join(', ')}; ${fresh.length} would be added`, conflicts: differ, ...(fresh.length ? { write: kept(JSON.stringify({ ...a, ...Object.fromEntries(fresh.map((k) => [k, b[k]])) })) } : {}) };
    return { path: e.path, action: 'merge', detail: `${fresh.length} added${differ.length ? `, ${differ.length} ${choice === 'take' ? 'taken from the file' : 'kept as here'}` : ''}`, write: kept(JSON.stringify(merged)) };
  });
}

/** Writes what the plan says. The files are written one by one, each in one step, after the plan was made whole. */
export function apply(home: string, items: readonly PlanItem[]): number {
  let n = 0;
  for (const it of items) {
    if (it.write === undefined) continue;
    const file = join(home, ...it.path.split('/'));
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.sync-tmp`;
    writeFileSync(tmp, it.write, PRIVATE.has(it.path) ? { mode: 0o600 } : {});
    renameSync(tmp, file);
    n += 1;
  }
  return n;
}
