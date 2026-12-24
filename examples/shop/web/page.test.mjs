import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page } from './page.mjs';

test('the page shows each item and the price', () => {
  const html = page({ basket: [{ name: 'Mug', cents: 1200, count: 2 }], cents: 2400 });
  assert.match(html, /2 x Mug/);
  assert.match(html, /24\.00/);
});

test('a name cannot add markup to the page', () => {
  assert.doesNotMatch(page({ basket: [{ name: '<b>Mug', cents: 1, count: 1 }], cents: 1 }), /<b>/);
});
