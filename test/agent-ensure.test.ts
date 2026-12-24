// A missing provider program is installed only from a plain npm package, and the command is said first.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ensureInstalled, npmPackage } from '../src/core/agents/ensure.ts';

test('only a plain npm package is installed unasked', async () => {
  assert.equal(npmPackage('npm install -g @openai/codex'), '@openai/codex');
  assert.equal(npmPackage('see https://example.test/install'), null);
  assert.equal(npmPackage('npm install -g a && other'), null);
  const said: string[] = [];
  let installed = false;
  const path = await ensureInstalled({ name: 'X', command: 'x', install: 'npm install -g x-cli' }, (l) => said.push(l), async () => { installed = true; return 0; }, async () => (installed ? '/bin/x' : null));
  assert.equal(path, '/bin/x');
  assert.match(said[0]!, /Installing its latest version now: npm install -g x-cli/);
});
