import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bare, execute } from '../src/ui/commands.ts';

test('the package installs one command name', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { bin: Record<string, string> };
  assert.deepEqual(Object.keys(pkg.bin), ['onecrew']);
});

test('inside the product, the bare form and onecrew make the same engine call', async () => {
  const calls: string[] = [];
  const client = { call: async (m: string, p?: unknown) => { calls.push(`${m} ${JSON.stringify(p ?? null)}`); return [{ name: 'web', result: 'not running' }] as unknown; } };
  const status = { projects: [{ name: 'web' }], entries: [], defaultProjects: [] };
  const ctx = { client: { call: async (m: string, p?: unknown) => (m === 'status' ? status : client.call(m, p)) } as never, out: () => undefined, interactive: false, json: false, ask: null };
  for (const line of ['stop web', 'onecrew stop web']) await execute(line, ctx);
  assert.equal(calls.length, 2);
  assert.equal(new Set(calls).size, 1);
  assert.equal(bare('octopus start'), 'octopus start', 'only the whole word is a name');
});
