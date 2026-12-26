// Output lines are coloured by what they report, and `open` opens only an address the project declared or printed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execute } from '../src/ui/commands.ts';
import { levelColor } from '../src/ui/loglevel.ts';
import { projectSide } from '../src/ui/project-side.ts';

test('errors are red, warnings yellow, good news green, and a count of none is good news', () => {
  const of = (l: string) => levelColor(l);
  assert.equal(of('TypeError: x is undefined'), 'red');
  assert.equal(of('    at run (file.ts:3:1)'), 'red');
  assert.equal(of('npm warn deprecated left-pad'), 'yellow');
  assert.equal(of('Compiled with 0 errors'), 'green');
  assert.equal(of('[info] request /health'), 'cyan');
  assert.equal(of('GET /health 200'), 'darkgray');
});

test('a service row opens its address on a click', () => {
  const rows = projectSide({ project: 'web', entries: [], tasks: [], links: ['app http://localhost:3000'], up: new Map(), inside: [] }, 20);
  const row = rows.find((r) => r.fill);
  assert.deepEqual([row?.fill, row?.run], ['open web http://localhost:3000', true]);
});

test('open opens the printed address, and nothing it did not find', async () => {
  const opened: string[] = [];
  const said: string[] = [];
  const client = { root: '/w', call: async (m: string) => (m === 'logs' ? ['ready on http://localhost:5173/'] : m === 'status' ? { projects: [{ name: 'web', kind: 'node' }], entries: [{ name: 'web', state: 'running' }] } : []) };
  const ctx = { client, out: (t: string) => said.push(t), browse: (url: string) => opened.push(url) } as never;
  await execute('open web', ctx);
  await execute('open web http://example.com', ctx);
  assert.deepEqual(opened, ['http://localhost:5173/']);
  assert.match(said.join('\n'), /has no address/);
  await execute('open api', ctx);
  assert.match(said.at(-1)!, /usage: open <project>/);
});
