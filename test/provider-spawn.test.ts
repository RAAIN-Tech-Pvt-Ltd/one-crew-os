// Provider CLIs are started without a shell: native programs get their arguments unchanged, and a Windows .cmd shim
// keeps a model alias containing a space as one argument. A missing command stays a missing command.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { nodeSpawner, windowsSearchPath } from '../src/core/agentops/providers.ts';

test('a missing command is reported as not installed, never as a pass', async () => {
  const r = await nodeSpawner('onecrew-command-that-is-not-installed', [], { cwd: process.cwd(), env: process.env as Record<string, string>, input: '', timeoutMs: 20_000 });
  assert.equal(r.code, 127);
});

test('a Windows .cmd shim receives a model alias with a space as one argument', { skip: process.platform !== 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew spawn '));
  const shim = join(dir, 'echo args.cmd');
  writeFileSync(shim, '@echo off\r\necho [%~1]\r\necho [%~2]\r\n');
  const r = await nodeSpawner(shim, ['my model', 'plain'], { cwd: dir, env: process.env as Record<string, string>, input: '', timeoutMs: 20_000 });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^\[my model\]$/m, `alias kept whole: ${r.stdout}`);
  assert.match(r.stdout, /^\[plain\]$/m);
});

test('a shell metacharacter in an argument stays data, it does not start a command', { skip: process.platform !== 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew spawn '));
  const argv = join(dir, 'argv.mjs');
  writeFileSync(argv, 'console.log(JSON.stringify(process.argv.slice(2)));\n');
  const shim = join(dir, 'argv.cmd');
  writeFileSync(shim, `@node "${argv}" %*\r\n`);
  const r = await nodeSpawner(shim, ['a&b', 'c|d', 'my model'], { cwd: dir, env: process.env as Record<string, string>, input: '', timeoutMs: 20_000 });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), ['a&b', 'c|d', 'my model']);
});

test('a window path resolves .cmd shims the way the shell does', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-path-'));
  writeFileSync(join(dir, 'claude.cmd'), '@echo off\r\n');
  writeFileSync(join(dir, 'not-an-exe.txt'), '');
  assert.equal(windowsSearchPath('claude', { ...process.env, PATH: dir, PATHEXT: '.EXE;.CMD' })?.toLowerCase(), join(dir, 'claude.cmd').toLowerCase());
  assert.equal(windowsSearchPath('not-an-exe', { ...process.env, PATH: dir, PATHEXT: '.EXE;.CMD' }), undefined, 'an extension the OS will not run is not resolved');
});
