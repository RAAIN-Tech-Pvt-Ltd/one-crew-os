/**
 * License tokens: a signed statement from the platform that an account may use some entitlements on one device
 * until a given time. Format: `v1.<kid>.<payload>.<signature>`, where payload is base64url canonical JSON and the
 * Ed25519 signature covers `v1.<kid>.<payload>`.
 *
 * The engine only verifies. It never decides what an entitlement unlocks: a module declares the entitlement it
 * needs, and closed modules repeat this check themselves against keys pinned in their own code.
 */
import { b64url, canonicalJson, fromB64url, verifySignature, type Keyring } from './sign.ts';

export interface LicenseClaims {
  v: 1;
  /** Token id, for audit. */
  jti: string;
  /** Account id. */
  sub: string;
  /** Plan name, for display only; checks use `ent`. */
  plan: string;
  /** Entitlements this token grants. */
  ent: string[];
  /** Device id the token is bound to (a hash, never raw hardware data). */
  dev: string;
  /** Issued at, seconds since the epoch. */
  iat: number;
  /** Refresh due: after this the token is in grace. */
  exp: number;
  /** Hard end: after this the token grants nothing. Equal to `exp` when the subscription itself ends at `exp`. */
  grace: number;
}

export type LicenseState = 'valid' | 'grace' | 'expired' | 'invalid';

export interface LicenseCheck {
  state: LicenseState;
  reason?: string;
  claims?: LicenseClaims;
}

/** Tolerated clock difference between the platform and this machine. */
export const CLOCK_SKEW_S = 300;

export function encodeToken(kid: string, claims: LicenseClaims, sign: (data: Buffer) => Buffer): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(kid)) throw new Error('bad key id');
  const head = `v1.${kid}.${b64url(canonicalJson(claims))}`;
  return `${head}.${b64url(sign(Buffer.from(head)))}`;
}

export interface VerifyOptions {
  keyring: Keyring;
  deviceId: string;
  /** Current time, seconds. Pass the highest time this machine has seen to resist clock rollback. */
  now: number;
}

export function verifyLicense(token: string, opts: VerifyOptions): LicenseCheck {
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return { state: 'invalid', reason: 'malformed token' };
  const [, kid, payload, sig] = parts as [string, string, string, string];
  if (!verifySignature(opts.keyring, kid, `v1.${kid}.${payload}`, sig)) return { state: 'invalid', reason: 'signature does not verify' };
  const claims = parseClaims(payload);
  if (!claims) return { state: 'invalid', reason: 'malformed claims' };
  if (claims.dev !== opts.deviceId) return { state: 'invalid', reason: 'token belongs to another device', claims };
  if (claims.iat > opts.now + CLOCK_SKEW_S) return { state: 'invalid', reason: 'token issued in the future (check the clock)', claims };
  if (opts.now < claims.exp) return { state: 'valid', claims };
  if (opts.now < claims.grace) return { state: 'grace', reason: 'offline grace: refresh the license', claims };
  return { state: 'expired', reason: 'license expired', claims };
}

/** Whether a check grants `entitlement`. Grace counts: offline work never breaks before the hard end. */
export function grants(check: LicenseCheck, entitlement: string): boolean {
  return (check.state === 'valid' || check.state === 'grace') && !!check.claims?.ent.includes(entitlement);
}

function parseClaims(payload: string): LicenseClaims | null {
  const bytes = fromB64url(payload);
  if (!bytes) return null;
  let c: unknown;
  try {
    c = JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
  if (!c || typeof c !== 'object') return null;
  const o = c as Record<string, unknown>;
  const str = (k: string) => typeof o[k] === 'string' && (o[k] as string).length > 0;
  const int = (k: string) => Number.isSafeInteger(o[k]);
  if (o.v !== 1 || !str('jti') || !str('sub') || !str('plan') || !str('dev') || !int('iat') || !int('exp') || !int('grace')) return null;
  if (!Array.isArray(o.ent) || !o.ent.every((e) => typeof e === 'string')) return null;
  if ((o.grace as number) < (o.exp as number)) return null;
  return o as unknown as LicenseClaims;
}
