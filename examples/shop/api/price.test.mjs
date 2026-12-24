import assert from 'node:assert/strict';
import { test } from 'node:test';
import { total } from './price.mjs';

const basket = [{ name: 'Mug', cents: 1200, count: 2 }, { name: 'Tea', cents: 600, count: 1 }];

test('a basket costs the sum of its items', () => {
  assert.equal(total(basket), 3000);
});

test('a discount of 10 percent takes 10 percent off', () => {
  assert.equal(total(basket, 10), 2700);
});
