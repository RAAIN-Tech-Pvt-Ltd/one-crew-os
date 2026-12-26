/**
 * The license on this machine: where the token is kept, when it is refreshed, and what happens when the platform
 * says no. The platform is reached only through `LicenseSource`, so the engine carries no billing logic.
 *
 * - Refresh is attempted when the token is within `REFRESH_WINDOW_S` of its refresh time, or past it.
 * - Platform unreachable: keep the token; it works until its hard end (offline grace).
 * - Platform says revoked (refund, chargeback, removed device, ended subscription): delete the token at once.
 * - The highest time seen is stored, so turning the clock back does not extend grace.
 */
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { dataHome } from '../paths.ts';
import { writePrivate } from './device.ts';
import { grants, verifyLicense, type LicenseCheck } from './license.ts';
import type { Keyring } from './sign.ts';

export const REFRESH_WINDOW_S = 7 * 24 * 3600;

export type RefreshResult =
  | { kind: 'token'; token: string }
  | { kind: 'revoked'; reason: string }
  | { kind: 'unavailable'; reason: string };

/** The platform's license endpoint, as seen by the engine. */
export interface LicenseSource {
  /** `secret` is the device's refresh secret, issued once when the device was linked at sign-in. */
  refresh(req: { deviceId: string; secret: string }): Promise<RefreshResult>;
}

interface Stored {
  token: string | null;
  secret: string | null;
  /** Highest wall-clock time seen, seconds. */
  lastSeen: number;
}

export interface LicenseManagerOptions {
  keyring: Keyring;
  deviceId: string;
  home?: string;
  source?: LicenseSource;
  clock?: () => number;
}

export class LicenseManager {
  readonly file: string;
  private readonly keyring: Keyring;
  private readonly deviceId: string;
  private readonly source: LicenseSource | undefined;
  private readonly clock: () => number;

  constructor(opts: LicenseManagerOptions) {
    this.file = join(opts.home ?? dataHome(), 'license', 'license.json');
    this.keyring = opts.keyring;
    this.deviceId = opts.deviceId;
    this.source = opts.source;
    this.clock = opts.clock ?? (() => Math.floor(Date.now() / 1000));
  }

  /** The stored token checked against the trusted keys, this device and the clock. */
  check(): LicenseCheck {
    const s = this.read();
    const now = this.now(s);
    if (!s.token) return { state: 'invalid', reason: 'not signed in' };
    return verifyLicense(s.token, { keyring: this.keyring, deviceId: this.deviceId, now });
  }

  has(entitlement: string): boolean {
    return grants(this.check(), entitlement);
  }

  /**
   * Store a token the platform issued, and the device secret on sign-in. Refuses a token that does not verify. A token
   * the platform issued later than any time seen is proof of the time, so a clock that once ran ahead does not hold it back.
   */
  install(token: string, secret?: string): LicenseCheck {
    const s = this.read();
    const fresh = verifyLicense(token, { keyring: this.keyring, deviceId: this.deviceId, now: this.clock() });
    const known = verifyLicense(s.token ?? '', { keyring: this.keyring, deviceId: this.deviceId, now: this.clock() });
    const now = fresh.state === 'valid' && fresh.claims!.iat > (known.claims?.iat ?? 0) ? this.clock() : this.now(s);
    const check = verifyLicense(token, { keyring: this.keyring, deviceId: this.deviceId, now });
    if (check.state !== 'valid') return check;
    this.write({ token, secret: secret ?? s.secret, lastSeen: now });
    return check;
  }

  token(): string | null {
    return this.read().token;
  }

  /** The device's refresh secret, also used to authenticate module downloads. */
  secret(): string | null {
    return this.read().secret;
  }

  needsRefresh(): boolean {
    const c = this.check();
    if (!c.claims) return c.reason !== 'not signed in';
    return this.now(this.read()) >= c.claims.exp - REFRESH_WINDOW_S;
  }

  /** Ask the platform for a fresh token. Returns the check after applying the answer. */
  async refresh(): Promise<LicenseCheck & { outcome: RefreshResult['kind'] | 'no-source' }> {
    if (!this.source) return { ...this.check(), outcome: 'no-source' };
    const s = this.read();
    if (!s.secret) return { state: 'invalid', reason: 'not signed in', outcome: 'no-source' };
    let res: RefreshResult;
    try {
      res = await this.source.refresh({ deviceId: this.deviceId, secret: s.secret });
    } catch (e) {
      res = { kind: 'unavailable', reason: (e as Error).message };
    }
    if (res.kind === 'revoked') {
      this.signOut();
      return { state: 'invalid', reason: res.reason, outcome: 'revoked' };
    }
    if (res.kind === 'token') {
      const c = this.install(res.token);
      return { ...(c.state === 'valid' ? c : this.check()), outcome: 'token' };
    }
    return { ...this.check(), outcome: 'unavailable' };
  }

  signOut(): void {
    const s = this.read();
    this.write({ token: null, secret: null, lastSeen: s.lastSeen });
  }

  /** Remove every trace of the license on this machine. */
  purge(): void {
    rmSync(this.file, { force: true });
  }

  private now(s: Stored): number {
    const now = Math.max(this.clock(), s.lastSeen);
    if (now > s.lastSeen) this.write({ ...s, lastSeen: now });
    return now;
  }

  private read(): Stored {
    try {
      const o = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Stored>;
      return { token: typeof o.token === 'string' ? o.token : null, secret: typeof o.secret === 'string' ? o.secret : null, lastSeen: Number.isSafeInteger(o.lastSeen) ? (o.lastSeen as number) : 0 };
    } catch {
      return { token: null, secret: null, lastSeen: 0 };
    }
  }

  private write(s: Stored): void {
    writePrivate(this.file, JSON.stringify(s));
  }
}
