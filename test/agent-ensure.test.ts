// A missing provider program is installed only from a plain npm package, and the command is said first.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ensureInstalled, NO_NPM, npmPackage } from '../src/core/agents/ensure.ts';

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

test('without npm, as where OneCrew OS came with its own Node.js, it names the way that works', async () => {
  const said: string[] = [];
  const tool = { name: 'X', command: 'x', install: 'npm install -g x-cli', docs: 'https://x.example/install' };
  assert.equal(await ensureInstalled(tool, (l) => said.push(l), async () => NO_NPM, async () => null), null);
  assert.equal(said.at(-1), 'X could not be installed. Its own page has a way without npm: https://x.example/install');
  await ensureInstalled(tool, (l) => said.push(l), async () => 1, async () => null);
  assert.equal(said.at(-1), 'X could not be installed. Run it yourself: npm install -g x-cli');
});
