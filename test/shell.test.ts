import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { execute } from '../src/ui/commands.ts';
import { newScope } from '../src/ui/scope.ts';
import { makeWorkspace } from './helpers.ts';

test('! runs the rest of the line, as typed, in the active project, and asks for one when there is none', async () => {
  const calls: { dir: string; command: string; name: string }[] = [];
  const status = { root: '/w', projects: [{ name: 'web', dir: '/w/web' }], entries: [] };
  const client = { call: async (m: string, p?: unknown) => { if (m === 'status') return status; calls.push(p as never); return {}; } };
  const scope = newScope();
  const ctx = { client: client as never, out: () => undefined, interactive: true, json: false, ask: null, scope };
  await assert.rejects(execute('!npm ci', ctx), /use <project>/);
  scope.active = 'web';
  await execute('!npm run build -- --flag="a  b"', ctx);
  await execute('sh git log', ctx);
  assert.deepEqual(calls.map((c) => [c.name, c.dir, c.command]), [['web:sh', '/w/web', 'npm run build -- --flag="a  b"'], ['web:sh', '/w/web', 'git log']]);
});

test('onecrew exec runs in the project folder and exits with the command\'s code', async () => {
  const fx = makeWorkspace();
  try {
    const bin = fileURLToPath(new URL('../bin/onecrew.js', import.meta.url));
    const r = spawnSync(process.execPath, [bin, '-C', fx.root, 'exec', 'web', '--', 'node', '-p', '"process.cwd()"'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(realpathSync(r.stdout.trim()).toLowerCase(), realpathSync(fx.dir('acme-web')).toLowerCase());
    assert.equal(spawnSync(process.execPath, [bin, '-C', fx.root, 'exec', 'web', '--', 'node', '-e', '"process.exit(7)"'], { encoding: 'utf8' }).status, 7);
  } finally { await fx.cleanup(); }
});
