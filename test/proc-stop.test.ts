// Stopping a process waits for what it started, and forces what does not end.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { killTree } from '../src/core/proc.ts';

/** A process that ends at once when asked, over one that takes `ms` to end. */
async function family(ms: number): Promise<number> {
  const child = `process.on('SIGTERM', () => setTimeout(() => process.exit(), ${ms})); setInterval(() => {}, 1000); console.log('ready')`;
  const parent = `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: ['ignore', 'inherit', 'ignore'] }); setInterval(() => {}, 1000)`;
  const p = spawn(process.execPath, ['-e', parent], { detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((r) => p.stdout.once('data', r));
  return p.pid!;
}

test('a child that needs a moment to end is waited for, and one that does not end is forced', { skip: process.platform === 'win32' }, async () => {
  assert.deepEqual(await killTree(await family(300), 3000), { method: 'graceful', survivors: [] });
  assert.deepEqual(await killTree(await family(60_000), 400), { method: 'forced', survivors: [] });
});

test('children that were just forced to end are not reported as left over, with no waiting time left', async () => {
  assert.deepEqual(await killTree(await family(60_000), 0), { method: 'forced', survivors: [] });
});
