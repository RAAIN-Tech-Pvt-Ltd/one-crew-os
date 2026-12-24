import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { storeFor } from '../src/core/work/brief.ts';
import { addItem } from '../src/core/work/ops.ts';

test('a lock its holder has not written yet is waited for, not taken', () => {
  const store = storeFor(mkdtempSync(join(tmpdir(), 'crew-lock-')), null);
  mkdirSync(store.dir, { recursive: true });
  writeFileSync(store.lockPath, ''); // the moment between another process creating the lock and writing it
  const started = Date.now();
  addItem(store, { session: 's', agent: 'a' }, { title: 'after the holder' });
  assert.ok(Date.now() - started >= 1500, 'an unreadable lock is only left over once it is old');
});
