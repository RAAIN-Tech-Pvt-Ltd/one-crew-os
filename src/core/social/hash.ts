/** The fingerprint of exactly what would be published: each account's text, title and media, in one fixed order. */
import { createHash } from 'node:crypto';
import type { Variant } from './types.ts';

export function hashOf(variants: readonly Variant[]): string {
  const plain = [...variants].sort((a, b) => a.account.localeCompare(b.account)).map((v) => [v.account, v.title ?? '', v.text, v.media.map((m) => [m.sha256, m.alt])]);
  return createHash('sha256').update(JSON.stringify(plain)).digest('hex');
}
