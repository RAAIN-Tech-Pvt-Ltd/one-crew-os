import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
// What the command line can do, the product's own prompt can do too, so the terminal screen and the web lack nothing.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { COMMANDS, execute } from '../src/ui/commands.ts';

/** Words that only make sense in a shell: they start, install or describe the program itself. */
const SHELL_ONLY = new Set(['--version', '-v', 'version', '--help', '-h', 'console', 'completion', 'hook', 'logo', 'terminal-profile', 'exec', 'list', 'workflows']);

test('every command of the command line is accepted inside the product', () => {
  const src = readFileSync(new URL('../src/core/cli.ts', import.meta.url), 'utf8');
  const verbs = new Set([...src.matchAll(/(?:verb|args\[0\]) === '([a-z-]+)'|case '([a-z-]+)'/g)].map((m) => (m[1] ?? m[2])!));
  const missing = [...verbs].filter((v) => !SHELL_ONLY.has(v) && !COMMANDS.includes(v));
  assert.deepEqual(missing, []);
});

test('a command answered by the command line is not called unknown at the prompt', async () => {
  const said: string[] = [];
  const client = { root: process.cwd(), call: async () => ({}) };
  await execute('risk git status', { client: client as never, out: (t) => said.push(t), interactive: true, json: false, ask: null });
  assert.ok(said.length && !/unknown command/.test(said.join('\n')), said.join('\n'));
});

test('onecrew web start is refused as an unknown command', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/onecrew.js', import.meta.url)), 'web', 'start'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stdout + r.stderr, /unknown command 'web'/);
});
