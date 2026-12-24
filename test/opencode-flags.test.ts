import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitOpencode } from '../src/core/agentpane/opencode.ts';

test('--standalone is passed only to an OpenCode that takes it, and left alone when its help cannot be read', () => {
  const args = ['run', '--format', 'json', '--standalone', '--session', 's'];
  assert.deepEqual(fitOpencode(args, 'old', () => '--format --session'), ['run', '--format', 'json', '--session', 's']);
  assert.deepEqual(fitOpencode(args, 'new', () => '--format --standalone'), args);
  assert.deepEqual(fitOpencode(args, 'gone', () => ''), args);
  assert.deepEqual(fitOpencode(['auth', 'login'], 'old', () => { throw new Error('not asked'); }), ['auth', 'login']);
});
