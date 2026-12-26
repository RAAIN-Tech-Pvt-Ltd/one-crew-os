/**
 * Secrets for a server that has no secret store of its own: one file, each secret encrypted with AES-256-GCM under a key
 * the server is given in ONECREW_SECRETS_KEY, for example as a systemd credential. The file alone tells nothing.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { KeychainSecrets, SECRET_NAME } from './keychain.ts';
import type { SecretStore } from './types.ts';

export const SECRETS_KEY = 'ONECREW_SECRETS_KEY';
interface Sealed { iv: string; tag: string; data: string }

export class VaultSecrets implements SecretStore {
  readonly id = 'vault';
  private readonly file: string;
  private readonly key: Buffer;
  constructor(home: string, key: string) {
    this.file = join(home, 'secrets.json');
    this.key = Buffer.from(key.trim(), 'base64');
    if (this.key.length !== 32) throw new Error(`${SECRETS_KEY} must be 32 random bytes in base64, such as the output of: openssl rand -base64 32`);
  }
  private items(): Record<string, Sealed> { return readRecord<{ items?: Record<string, Sealed> }>(this.file, {}).items ?? {}; }
  get(name: string): string | undefined {
    const s = Object.entries(this.items()).find(([k]) => k === name)?.[1];
    if (!s) return undefined;
    const d = createDecipheriv('aes-256-gcm', this.key, Buffer.from(s.iv, 'base64'), { authTagLength: 16 });
    // The name is sealed in, so one secret cannot be put in another's place.
    d.setAAD(Buffer.from(name));
    d.setAuthTag(Buffer.from(s.tag, 'base64'));
    try { return Buffer.concat([d.update(Buffer.from(s.data, 'base64')), d.final()]).toString('utf8'); } catch { throw new Error(`the secret ${name} cannot be opened: ${SECRETS_KEY} is not the key it was kept with, or the file was changed`); }
  }
  set(name: string, value: string): void {
    if (!SECRET_NAME.test(name)) throw new Error(`invalid secret name '${name}'`);
    if (!value) throw new Error(`the secret ${name} is empty`);
    const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', this.key, iv, { authTagLength: 16 });
    c.setAAD(Buffer.from(name));
    const data = Buffer.concat([c.update(value, 'utf8'), c.final()]).toString('base64');
    writeJsonAtomic(this.file, { version: 1, items: { ...this.items(), [name]: { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data } } }, 0o600);
  }
  delete(name: string): void { const { [name]: _, ...items } = this.items(); writeJsonAtomic(this.file, { version: 1, items }, 0o600); }
}

/** Where this computer keeps secrets: the encrypted file when it was given a key, the operating system's store otherwise. */
export const secretStore = (home: string, env: NodeJS.ProcessEnv = process.env): SecretStore => (env[SECRETS_KEY] ? new VaultSecrets(home, env[SECRETS_KEY]) : new KeychainSecrets());
/** A secret by its name: the environment first, so a server can give it, then what `onecrew social secret set` kept. */
export const secretNamed = (name: string, env: NodeJS.ProcessEnv, secrets: () => SecretStore): string | undefined => env[name]?.trim() || secrets().get(name) || undefined;
