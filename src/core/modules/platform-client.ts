/**
 * The engine's client for the licensing platform: sign-in (device authorization flow), license refresh and module
 * downloads. Nothing it receives is trusted on its own: tokens and packages are verified against the compiled-in
 * keys before they are stored, so pointing onecrew at another server cannot grant anything.
 */
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { LicenseSource, RefreshResult } from './license-store.ts';
import { MANIFEST, SIGNATURE, verifyPackage } from './loader.ts';
import type { ModuleManifest } from './contract.ts';
import type { Keyring } from './sign.ts';

/** Set by a release build. Empty means no platform is configured; ONECREW_PLATFORM_URL overrides it. */
export const PLATFORM_URL = '';

export function platformUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.ONECREW_PLATFORM_URL || PLATFORM_URL;
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`ONECREW_PLATFORM_URL is not a URL: ${raw}`);
  }
  const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) throw new Error('the platform must be reached over https');
  return u.origin;
}

export interface DeviceLoginStart {
  device_code: string;
  user_code: string;
  verification_uri: string;
  interval: number;
  expires_in: number;
}

export class PlatformClient implements LicenseSource {
  private readonly base: string;
  private readonly timeoutMs: number;

  constructor(base: string, timeoutMs = 15_000) {
    this.base = base;
    this.timeoutMs = timeoutMs;
  }

  private async call(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<{ status: number; body: any }> {
    const res = await fetch(this.base + path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: { accept: 'application/json', ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = { error: text.slice(0, 200) };
    }
    return { status: res.status, body };
  }

  async startLogin(deviceId: string, name: string): Promise<DeviceLoginStart> {
    const r = await this.call('/v1/device/code', { body: { deviceId, name } });
    if (r.status !== 200) throw new Error(r.body?.error ?? `sign-in failed (${r.status})`);
    return r.body as DeviceLoginStart;
  }

  /** Poll until approved, denied or expired. */
  async finishLogin(start: DeviceLoginStart, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<{ token: string; secret: string }> {
    let interval = Math.max(1, start.interval) * 1000;
    const deadline = Date.now() + start.expires_in * 1000;
    while (Date.now() < deadline) {
      await sleep(interval);
      const r = await this.call('/v1/device/token', { body: { device_code: start.device_code } });
      if (r.status === 200) return r.body as { token: string; secret: string };
      const err = r.body?.error;
      if (err === 'authorization_pending') continue;
      if (err === 'slow_down') {
        interval += 5000;
        continue;
      }
      if (err === 'expired_token') throw new Error('the code expired; run onecrew login again');
      throw new Error(r.body?.error_description ?? err ?? `sign-in failed (${r.status})`);
    }
    throw new Error('the code expired; run onecrew login again');
  }

  async refresh(req: { deviceId: string; secret: string }): Promise<RefreshResult> {
    let r;
    try {
      r = await this.call('/v1/license/refresh', { body: req });
    } catch (e) {
      return { kind: 'unavailable', reason: (e as Error).message };
    }
    const k = r.body?.kind;
    if (r.status === 200 && k === 'token' && typeof r.body.token === 'string') return { kind: 'token', token: r.body.token };
    if (r.status === 200 && k === 'revoked') return { kind: 'revoked', reason: String(r.body.reason ?? 'revoked') };
    return { kind: 'unavailable', reason: `platform answered ${r.status}` };
  }

  private auth(deviceId: string, secret: string) {
    return { 'onecrew-device': deviceId, authorization: `Device ${secret}` };
  }

  async listModules(deviceId: string, secret: string): Promise<{ id: string; version: string }[]> {
    const r = await this.call('/v1/modules', { headers: this.auth(deviceId, secret) });
    if (r.status !== 200) throw new Error(r.body?.error ?? `module list failed (${r.status})`);
    return (r.body?.modules ?? []) as { id: string; version: string }[];
  }

  /** A module's own service, scoped to `/v1/m/<module>/`. The path is checked so it cannot leave that prefix. */
  async moduleCall(deviceId: string, secret: string, moduleId: string, method: 'GET' | 'PUT' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
    if (!/^[a-z][a-z0-9-]{1,39}$/.test(moduleId)) throw new Error('bad module id');
    if (!/^[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*(\?[A-Za-z0-9._~=&%-]*)?$/.test(path) || path.split('?')[0]!.split('/').some((p) => p === '..' || p === '.')) throw new Error(`bad module path ${path}`);
    const r = await this.call(`/v1/m/${moduleId}/${path}`, { method, headers: this.auth(deviceId, secret), ...(body !== undefined ? { body } : {}) });
    return { status: r.status, json: r.body };
  }

  async downloadModule(deviceId: string, secret: string, id: string, version: string): Promise<{ manifest: ModuleManifest; signature: { kid: string; sig: string }; files: Record<string, string> }> {
    const r = await this.call(`/v1/modules/${encodeURIComponent(id)}/${encodeURIComponent(version)}`, { headers: this.auth(deviceId, secret) });
    if (r.status !== 200) throw new Error(r.body?.error ?? `download failed (${r.status})`);
    return r.body;
  }
}

/**
 * Write a downloaded package to a staging folder, verify it exactly as the loader will, and only then swap it into
 * `<modulesRoot>/<id>`. A package that fails verification never replaces a working one.
 */
export function installPackage(modulesRoot: string, pkg: { manifest: ModuleManifest; signature: { kid: string; sig: string }; files: Record<string, string> }, keyring: Keyring): { ok: true; id: string; version: string } | { ok: false; reason: string } {
  const id = pkg?.manifest?.id;
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{1,39}$/.test(id)) return { ok: false, reason: 'bad module id' };
  mkdirSync(modulesRoot, { recursive: true });
  const stage = mkdtempSync(join(modulesRoot, `.stage-${id}-`));
  try {
    writeFileSync(join(stage, MANIFEST), JSON.stringify(pkg.manifest));
    writeFileSync(join(stage, SIGNATURE), JSON.stringify(pkg.signature));
    for (const [rel, b64] of Object.entries(pkg.files ?? {})) {
      if (!Object.hasOwn(pkg.manifest.files ?? {}, rel)) continue; // only files the signed manifest names
      if (!/^[A-Za-z0-9._\/-]{1,200}$/.test(rel) || rel.split('/').some((p) => p === '..' || p === '.' || p === '')) return { ok: false, reason: `bad path ${rel}` };
      const dest = join(stage, ...rel.split('/'));
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, Buffer.from(String(b64), 'base64'));
    }
    const check = verifyPackage(stage, keyring);
    if ('error' in check) return { ok: false, reason: check.error };
    if (check.manifest.id !== id) return { ok: false, reason: 'id mismatch' };
    const target = join(modulesRoot, id);
    const old = `${target}.old-${process.pid}`;
    rmSync(old, { recursive: true, force: true });
    try {
      renameSync(target, old);
    } catch {
      /* first install */
    }
    renameSync(stage, target);
    rmSync(old, { recursive: true, force: true });
    return { ok: true, id, version: check.manifest.version };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
