/** Windows Credential Manager, for real: this runs only on Windows, in CI (#388). */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { KeychainSecrets } from '../src/core/storage/keychain.ts';

test('Credential Manager keeps, reads and forgets a token, also a long one', { skip: process.platform !== 'win32' && 'needs Windows' }, () => {
  const s = new KeychainSecrets(), name = `test.${randomBytes(6).toString('hex')}`;
  try {
    for (const value of ['short token', randomBytes(3000).toString('base64url'), 'ünïcode ✓']) { s.set(name, value); assert.equal(s.get(name), value); }
  } finally { s.delete(name); }
  assert.equal(s.get(name), undefined);
});
