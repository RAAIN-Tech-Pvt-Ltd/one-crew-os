// Missing shell packages are installed once, saying so; a failure says why and gives nothing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ensureShellDeps, type ShellDeps } from '../src/core/shell/pty.ts';

test('missing shell packages are installed, and the reason is said when they still cannot load', async () => {
  const said: string[] = [];
  let installs = 0;
  const deps = {} as ShellDeps;
  assert.equal(await ensureShellDeps((l) => said.push(l), async () => (installs ? deps : 'missing'), async () => { installs++; }), deps);
  assert.match(said[0]!, /Installing them now/);
  assert.equal(await ensureShellDeps((l) => said.push(l), async () => 'no binary', async () => undefined), null);
  assert.ok(said.some((l) => l.includes('no binary')));
});
