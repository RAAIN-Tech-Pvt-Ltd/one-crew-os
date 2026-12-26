// The Repository tests view: it runs the terminal's own `tests` command and reads the history that command writes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { callRepo } from '../src/core/repo/api.ts';
import type { TestRun } from '../src/core/testing/tests.ts';
import { testsPageApi, type Crew } from '../src/web/tests-page.ts';
import { repo } from './module-helpers.ts';

const FILES: Record<string, string> = {
  'package.json': '{"name":"t","type":"module","scripts":{"test":"node --test \\"test/*.test.js\\""}}\n',
  ...Object.fromEntries(['a', 'b'].flatMap((n) => [
    [`src/${n}.js`, `export const ${n} = 1;\n`],
    [`test/${n}.test.js`, `import test from 'node:test';\nimport { ${n} } from '../src/${n}.js';\ntest('${n} is one', () => { if (${n} !== 1) throw new Error('no'); });\n`],
  ])),
};
interface Page { running: { selection: string } | null; problem: string; runs: { ok: boolean; selection: string; suites: { failed: string[] }[] }[] }
const none = new URLSearchParams();
// The runs these tests start are test runs of their own, not parts of this one.
delete process.env.NODE_TEST_CONTEXT;

test('the page runs the tests a change reaches with the same command as the terminal and shows the same history', async () => {
  const dir = repo(FILES), api = testsPageApi({ root: dir });
  // On the base branch itself every test runs, whatever changed.
  execFileSync('git', ['checkout', '-q', '-b', 'work'], { cwd: dir });
  const read = async (): Promise<Page> => await api.endpoints.tests!(none) as Page;
  writeFileSync(join(dir, 'src/a.js'), 'export const a = 2;\n');
  const choice = await api.endpoints['tests-select']!(none) as { notes: string[]; suites: { files: string[] }[] };
  assert.ok(choice.suites[0]!.files.includes('test/a.test.js'));
  assert.deepEqual(choice.notes.filter((n) => n.includes('reach it')), ['src/a.js: 1 test file(s) reach it'], 'the page says why each was chosen');
  await api.actions['tests-run']!.run({ selection: 'changed' });
  let page = await read();
  assert.equal(page.running?.selection, 'changed');
  assert.throws(() => api.actions['tests-run']!.run({ selection: 'all' }), /already running/);
  for (const end = Date.now() + 40_000; page.running && Date.now() < end; page = await read()) await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual([page.running, page.problem, page.runs.length, page.runs[0]?.ok, page.runs[0]?.suites[0]?.failed], [null, '', 1, false, ['a is one']]);
  const terminal = await callRepo(dir, 'tests.history', {}) as TestRun[];
  assert.deepEqual(terminal.map((r) => [r.selection, r.ok]), [['changed', false]]);
});

test('a run that could not start says why, and only a known selection is run', async () => {
  const asked: string[][] = [];
  const crew: Crew = (args) => { asked.push(args); return { done: Promise.resolve({ code: 2, out: '', err: 'no git here' }) }; };
  const api = testsPageApi({ root: repo(FILES), crew });
  assert.throws(() => api.actions['tests-run']!.run({ selection: '--all; rm' }), /selection is one of/);
  await api.actions['tests-run']!.run({ selection: 'unit' });
  await new Promise((r) => setTimeout(r, 10));
  const page = await api.endpoints.tests!(none) as Page;
  assert.deepEqual([asked, page.running, page.problem], [[['tests', '--unit', '--json']], null, 'no git here']);
  await assert.rejects(async () => { await api.actions['tests-stop']!.run({}); }, /no tests are running/);
});
