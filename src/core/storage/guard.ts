import { SECRET_PATTERNS } from '../secret-patterns.ts';
import type { Json } from './types.ts';

/** Throws when a value carries something shaped like a credential. The message names the kind, never the value. */
export function refuseSecrets(collection: string, key: string, value: Json): void {
  const text = JSON.stringify(value);
  for (const [re, kind] of SECRET_PATTERNS) {
    if (re.test(text)) throw new Error(`${collection}/${key} was not stored: it contains ${kind}. Keep credentials in the secret provider or the environment, not in storage`);
  }
}
