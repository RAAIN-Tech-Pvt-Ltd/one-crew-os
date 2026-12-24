// What every Storage adapter must do. Each adapter passes by being handed to `storageConformance`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Storage } from '../src/core/storage/index.ts';

export function storageConformance(label: string, make: () => Storage): void {
  test(`${label}: put, get, overwrite, delete and keys behave`, () => {
    const s = make();
    try {
      assert.equal(s.get('items', 'a'), undefined);
      s.put('items', 'a', { n: 1, list: [1, 'x', null], deep: { ok: true } });
      s.put('items', 'ab', 2);
      s.put('items', 'b', 'text');
      assert.deepEqual(s.get('items', 'a'), { n: 1, list: [1, 'x', null], deep: { ok: true } });
      s.put('items', 'a', { n: 2 });
      assert.deepEqual(s.get('items', 'a'), { n: 2 });
      assert.deepEqual(s.keys('items'), ['a', 'ab', 'b']);
      assert.deepEqual(s.keys('items', 'a'), ['a', 'ab']);
      assert.deepEqual(s.keys('nothing'), []);
      assert.equal(s.delete('items', 'a'), true);
      assert.equal(s.delete('items', 'a'), false);
      assert.deepEqual(s.collections(), ['items']);
      s.put('other', 'k', null);
      assert.deepEqual(s.collections(), ['items', 'other']);
      assert.equal(s.get('other', 'k'), null, 'null is a value, not absence');
    } finally { s.close(); }
  });

  test(`${label}: names that could escape their place are refused`, () => {
    const s = make();
    try {
      for (const bad of ['', '.hidden', '../x', 'a/b', 'a\\b', 'a..b', 'x'.repeat(200)]) {
        assert.throws(() => s.put('items', bad, 1), /invalid key/, `key ${JSON.stringify(bad)}`);
        assert.throws(() => s.put(bad, 'k', 1), /invalid collection/, `collection ${JSON.stringify(bad)}`);
      }
    } finally { s.close(); }
  });

  test(`${label}: a value that carries a credential is refused, and the message does not repeat it`, () => {
    const s = make();
    try {
      const secret = 'sk-' + 'q9w8e7r6t5y4u3i2o1p0';
      assert.throws(() => s.put('items', 'k', { header: `Bearer ${secret}` }), (e: Error) => /contains an API key/.test(e.message) && !e.message.includes(secret));
      assert.equal(s.get('items', 'k'), undefined);
    } finally { s.close(); }
  });

  test(`${label}: a transaction applies its writes and returns its result`, () => {
    const s = make();
    try {
      const out = s.transaction((tx) => { tx.put('t', 'a', 1); tx.put('t', 'b', 2); return tx.keys('t').length; });
      assert.equal(out, 2);
      assert.deepEqual(s.keys('t'), ['a', 'b']);
      assert.equal(s.transaction((tx) => s.transaction(() => tx.get('t', 'a'))), 1, 'a transaction inside one joins it');
    } finally { s.close(); }
  });

  test(`${label}: an adapter that claims atomic transactions rolls back on error`, () => {
    const s = make();
    try {
      s.put('t', 'keep', 'before');
      assert.throws(() => s.transaction((tx) => { tx.put('t', 'keep', 'after'); tx.put('t', 'new', 1); throw new Error('boom'); }), /boom/);
      if (s.capabilities().transactions === 'atomic') {
        assert.equal(s.get('t', 'keep'), 'before');
        assert.equal(s.get('t', 'new'), undefined);
      }
      // either way the store is usable and not left locked
      s.put('t', 'after-error', 1);
      assert.equal(s.get('t', 'after-error'), 1);
    } finally { s.close(); }
  });

  test(`${label}: it declares what it can do`, () => {
    const s = make();
    try {
      const c = s.capabilities();
      assert.ok(['none', 'serialized', 'atomic'].includes(c.transactions));
      assert.equal(typeof c.concurrentWriters, 'boolean');
      assert.ok(['none', 'sql'].includes(c.query));
      assert.ok(s.id.length > 0);
    } finally { s.close(); }
  });
}
