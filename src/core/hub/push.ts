/**
 * Phone notifications from the hub (#262): standard Web Push, so a paired phone is told when something new reaches its
 * person's Inbox instead of having to look.
 *
 * - The hub signs every push with its own key pair (VAPID, RFC 8292), made on first use and kept in a file only the hub's
 *   account can read. No Google, Apple or other account is needed.
 * - A phone subscribes from its own Notifications page. The hub keeps one subscription per paired phone and sends only
 *   to push services it knows, so a phone cannot make the hub call an address of its choosing.
 * - Each notification is encrypted for the phone alone (aes128gcm, RFC 8291), so the phone maker's push service that
 *   carries it cannot read it. It holds a title and the role or job that sent it, and nothing else.
 */
import { createCipheriv, createECDH, createHmac, createPrivateKey, randomBytes, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Http } from './signin.ts';

export const pushKeysFile = (home: string): string => join(home, 'hub', 'push-keys.json');
export const pushFile = (home: string): string => join(home, 'hub', 'push.json');

/** The push services a phone's browser hands out subscriptions on: Google (Chrome, Android), Mozilla, Apple, Microsoft. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^(updates\.)?push\.services\.mozilla\.com$/, /^([\w-]+\.)*push\.apple\.com$/, /^([\w-]+\.)*notify\.windows\.com$/];
export const MAX_TITLE = 120;
export const MAX_SOURCE = 60;

const b64u = (b: Buffer): string => b.toString('base64url');
const fromB64u = (s: unknown): Buffer | undefined => (typeof s === 'string' && /^[\w-]+={0,2}$/.test(s) ? Buffer.from(s, 'base64url') : undefined);

export interface PushKeys { publicKey: string; privateKey: string }

/** The hub's signing keys, made once with node's own crypto and written readable by the hub's account alone. */
export function pushKeys(home: string): PushKeys {
  const file = pushKeysFile(home);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as PushKeys;
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const keys = { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(keys), { mode: 0o600, flag: 'wx' });
  return keys;
}

export interface Subscription { device: string; employee: string; endpoint: string; p256dh: string; auth: string; created: number }

const load = (file: string): Subscription[] => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Subscription[]) : []);
const save = (file: string, all: Subscription[]): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(all, null, 2), { mode: 0o600 }); };

/** What a phone sent to subscribe, checked: an https endpoint on a known push service, and the phone's two keys. */
export function checkSubscription(b: unknown): { endpoint: string; p256dh: string; auth: string } | { error: string } {
  const o = (b && typeof b === 'object' ? b : {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  let u: URL;
  try { u = new URL(String(o.endpoint)); } catch { return { error: 'the subscription has no endpoint' }; }
  if (typeof o.endpoint !== 'string' || o.endpoint.length > 1000) return { error: 'the subscription has no endpoint' };
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return { error: 'the endpoint is not a plain https address' };
  if (!PUSH_HOSTS.some((h) => h.test(u.hostname))) return { error: `${u.hostname} is not a push service this hub sends to` };
  const key = fromB64u(o.keys?.p256dh);
  const auth = fromB64u(o.keys?.auth);
  if (!key || key.length !== 65 || key[0] !== 4) return { error: "the phone's key is not a P-256 public key" };
  try { const e = createECDH('prime256v1'); e.generateKeys(); e.computeSecret(key); } catch { return { error: "the phone's key is not a P-256 public key" }; }
  if (!auth || auth.length !== 16) return { error: "the phone's secret is not 16 bytes" };
  return { endpoint: o.endpoint, p256dh: b64u(key), auth: b64u(auth) };
}

/** Keeps a phone's subscription, replacing any it had: one per paired phone. */
export function subscribe(file: string, device: string, employee: string, s: { endpoint: string; p256dh: string; auth: string }, now = Date.now()): void {
  save(file, [...load(file).filter((x) => x.device !== device && x.endpoint !== s.endpoint), { device, employee, ...s, created: now }]);
}

/** Forgets a phone's subscription; true when it had one. */
export function unsubscribe(file: string, device: string): boolean {
  const all = load(file);
  const rest = all.filter((x) => x.device !== device);
  if (rest.length !== all.length) save(file, rest);
  return rest.length !== all.length;
}

/** The subscriptions of this person's phones that are still paired. */
export function subscriptionsOf(file: string, employee: string, paired: string[]): Subscription[] {
  return load(file).filter((x) => x.employee === employee && paired.includes(x.device));
}

/** A notification's text: a title and its source, one line each, cut to length, with nothing else. */
export function pushPayload(title: unknown, source: unknown): { title: string; source: string } | undefined {
  const clean = (v: unknown, max: number): string => String(typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim().slice(0, max);
  const t = clean(title, MAX_TITLE);
  return t ? { title: t, source: clean(source, MAX_SOURCE) || 'OneCrew OS' } : undefined;
}

const hmac = (key: Buffer, data: Buffer): Buffer => createHmac('sha256', key).update(data).digest();

/**
 * Encrypts a payload for one phone (RFC 8291, aes128gcm, one record). `fixed` sets the salt and the hub's one-time key,
 * for tests only; each real push gets fresh ones.
 */
export function encryptFor(payload: Buffer, p256dh: string, auth: string, fixed?: { salt: Buffer; privateKey: Buffer }): Buffer {
  const ua = Buffer.from(p256dh, 'base64url');
  const ecdh = createECDH('prime256v1');
  if (fixed) ecdh.setPrivateKey(fixed.privateKey); else ecdh.generateKeys();
  const as = ecdh.getPublicKey();
  const salt = fixed?.salt ?? randomBytes(16);
  const ikm = hmac(hmac(Buffer.from(auth, 'base64url'), ecdh.computeSecret(ua)), Buffer.concat([Buffer.from('WebPush: info\0'), ua, as, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01')).subarray(0, 12);
  const c = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([payload, Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(4096, 16);
  head[20] = as.length;
  return Buffer.concat([head, as, body]);
}

/** The Authorization header that proves the push comes from this hub (RFC 8292): a short-lived ES256 token and the public key. */
export function vapidAuth(endpoint: string, keys: PushKeys, subject: string, now = Date.now()): string {
  const pub = Buffer.from(keys.publicKey, 'base64url');
  const key = createPrivateKey({ key: { kty: 'EC', crv: 'P-256', d: keys.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: 'jwk' });
  const part = (o: unknown): string => b64u(Buffer.from(JSON.stringify(o)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  const sig = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64u(sig)}, k=${keys.publicKey}`;
}

/** Sends one notification to one phone; the push service's answer. 404 or 410 means the phone dropped the subscription. */
export async function sendPush(http: Http, s: Subscription, note: { title: string; source: string }, keys: PushKeys, subject: string, now = Date.now()): Promise<number> {
  const res = await http(s.endpoint, {
    method: 'POST',
    headers: { authorization: vapidAuth(s.endpoint, keys, subject, now), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'normal' },
    body: encryptFor(Buffer.from(JSON.stringify(note)), s.p256dh, s.auth),
  });
  return res.status;
}

/** Drops a subscription the push service says is gone. */
export function dropEndpoint(file: string, endpoint: string): void {
  const all = load(file);
  const rest = all.filter((x) => x.endpoint !== endpoint);
  if (rest.length !== all.length) save(file, rest);
}
