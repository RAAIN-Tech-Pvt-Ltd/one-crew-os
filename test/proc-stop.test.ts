// Stopping a process waits for what it started, and forces what does not end.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { Client } from '../src/core/daemon/client.ts';
import { descendants, forceEach, getProcessTable, isAlive, killTree, waitGone } from '../src/core/proc.ts';
import { execute } from '../src/ui/commands.ts';
import { makeWorkspace } from './helpers.ts';

/** A process that ends at once when asked, over one that takes `ms` to end. Windows ends a child with its parent unless it is detached. */
async function family(ms: number, detached = false): Promise<number> {
  const child = `process.on('SIGTERM', () => setTimeout(() => process.exit(), ${ms})); setInterval(() => {}, 1000); console.log('ready')`;
  const parent = `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { detached: ${detached}, windowsHide: true, stdio: ['ignore', 'inherit', 'ignore'] }); setInterval(() => {}, 1000)`;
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

test('on Windows a child whose parent has already gone is ended too, and never another program with its number', { skip: process.platform !== 'win32' }, async () => {
  const pid = await family(60_000, true), [child] = descendants(await getProcessTable(), pid).filter((p) => p.cmd.includes('ready'));
  assert.ok(child);
  process.kill(pid);
  assert.ok(await waitGone(pid, 5000));
  assert.equal(await forceEach([{ ...child, created: '2020-01-01T00:00:00.000Z' }]), false);
  assert.ok(isAlive(child.pid), 'a program that started at another time is left alone');
  assert.equal(await forceEach([child]), true);
  assert.ok(await waitGone(child.pid, 5000));
});

test('the background service has gone when daemon stop and down say so', async () => {
  const fx = makeWorkspace();
  try {
    for (const words of ['daemon stop', 'down']) {
      const client = await Client.open(fx.root), pid = client.daemonPid;
      await execute(words, { client, out: () => undefined, interactive: false, json: false, ask: async () => '' });
      assert.equal(isAlive(pid), false, words);
      client.close();
    }
  } finally { await fx.cleanup(); }
});
