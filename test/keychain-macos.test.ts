/** The macOS Keychain, for real: this runs only on a Mac, in CI (#220). */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { KeychainSecrets } from '../src/core/storage/keychain.ts';

test('the Keychain keeps, reads and forgets a token, also a long one', { skip: process.platform !== 'darwin' && 'needs a Mac' }, () => {
  const s = new KeychainSecrets(), name = `test.${randomBytes(6).toString('hex')}`;
  try {
    for (const value of ['short token', randomBytes(3000).toString('base64url'), 'ünïcode ✓']) { s.set(name, value); assert.equal(s.get(name), value); }
  } finally { s.delete(name); }
  assert.equal(s.get(name), undefined);
});
