/**
 * Signature primitives shared by license tokens and module packages.
 * Verification only: the engine never holds a private key. Ed25519 keys are passed as raw 32-byte public keys
 * (base64url), named by a key id so keys can be rotated without breaking tokens signed by an older key.
 */
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';

/** Trusted public keys by key id: `{ "k2026-1": "<base64url raw Ed25519 public key>" }`. */
export type Keyring = Readonly<Record<string, string>>;

export function b64url(data: Uint8Array | string): string {
  return Buffer.from(data).toString('base64url');
}

export function fromB64url(text: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  return Buffer.from(text, 'base64url');
}

export function sha256(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** JSON with sorted keys and no whitespace, so the same value always signs to the same bytes. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('non-finite number');
    if (value === undefined) throw new Error('undefined is not JSON');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

const keyCache = new Map<string, KeyObject>();

function publicKey(raw: string): KeyObject | null {
  const hit = keyCache.get(raw);
  if (hit) return hit;
  const bytes = fromB64url(raw);
  if (!bytes || bytes.length !== 32) return null;
  try {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw }, format: 'jwk' });
    keyCache.set(raw, key);
    return key;
  } catch {
    return null;
  }
}

/** True only when `sig` is a valid Ed25519 signature of `data` by the key named `kid` in `keyring`. */
export function verifySignature(keyring: Keyring, kid: string, data: Uint8Array | string, sig: string): boolean {
  if (!Object.hasOwn(keyring, kid)) return false;
  const key = publicKey(keyring[kid]!);
  const bytes = fromB64url(sig);
  if (!key || !bytes || bytes.length !== 64) return false;
  try {
    return verify(null, Buffer.from(data), key, bytes);
  } catch {
    return false;
  }
}
