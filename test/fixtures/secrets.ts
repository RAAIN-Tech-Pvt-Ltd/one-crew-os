import type { SecretStore } from '../../src/core/storage/types.ts';
/** A secret store in memory, for tests. */
export const memorySecrets = (kept: Record<string, string> = {}): SecretStore & { kept: Record<string, string> } => ({ id: 'memory', kept, get: (n) => kept[n], set: (n, v) => { kept[n] = v; }, delete: (n) => { delete kept[n]; } });
