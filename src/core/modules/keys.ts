/**
 * Public keys the shipped engine trusts: one set for license tokens, one for module packages, so a leak of one key
 * cannot forge the other.
 *
 * Deliberately empty until the production keys are created on the platform (see the platform's key tool): with no
 * trusted key, no license or module verifies, so nothing gated can load by accident. The keys are compiled in and
 * cannot be changed by configuration or environment variables; only a release can add or retire one.
 * Tests and development builds pass their own keyrings explicitly.
 */
import { join } from 'node:path';
import { dataHome } from '../paths.ts';
import type { Keyring } from './sign.ts';

export const TRUSTED_LICENSE_KEYS: Keyring = Object.freeze({});
export const TRUSTED_MODULE_KEYS: Keyring = Object.freeze({});

/** Where installed module packages live. */
export function modulesHome(home: string = dataHome()): string {
  return join(home, 'modules');
}
