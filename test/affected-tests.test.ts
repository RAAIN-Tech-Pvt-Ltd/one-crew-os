// `tests --changed` runs only the test files a change reaches, and falls back to everything when it cannot tell.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { affectedTests, coverageFloor, failedCases, narrowCommand, readCoverage } from '../src/core/testing/affected.ts';
import { flakyCases, type TestRun } from '../src/core/testing/tests.ts';
import { machine, repo } from './module-helpers.ts';

const FILES = {
  'package.json': '{"name":"t","type":"module","scripts":{"test":"node --test \\"test/*.test.js\\""}}\n',
  'README.md': 'x\n',
  'data/rates.json': '{}\n',
  'src/a.js': 'export const a = 1;\n',
  'src/b.js': "import { a } from './a.js';\nexport const b = a + 1;\n",
  'src/c.js': 'export const c = 3;\n',
  'test/a.test.js': "import test from 'node:test';\nimport { a } from '../src/a.js';\ntest('a is a number', () => { if (typeof a !== 'number') throw new Error('no'); });\n",
  'test/b.test.js': "import test from 'node:test';\nimport { b } from '../src/b.js';\ntest('b follows a', () => { if (b < 1) throw new Error('no'); });\n",
  'test/c.test.js': "import test from 'node:test';\ntest('c stands alone', () => {});\n",
};

test('a change selects the tests that reach it through imports, or by name, and nothing for a document', () => {
  const dir = repo(FILES);
  assert.deepEqual(affectedTests(dir, ['src/a.js']).tests, ['test/a.test.js', 'test/b.test.js'], 'b.test reaches a.js through b.js');
  assert.deepEqual(affectedTests(dir, ['src/c.js']).tests, ['test/c.test.js'], 'matched by name');
  assert.deepEqual(affectedTests(dir, ['test/b.test.js']).tests, ['test/b.test.js']);
  assert.deepEqual(affectedTests(dir, ['README.md']), { mode: 'selected', tests: [], reasons: ['no code changed'] });
});

test('any doubt runs everything: code no test reaches, a data file, test helpers', () => {
  const dir = repo({ ...FILES, 'src/d.js': 'export const d = 1;\n', 'test/helpers.js': '' });
  for (const [file, why] of [['src/d.js', /no test reaches src\/d\.js/], ['data/rates.json', /no test reaches data\/rates\.json/], ['test/helpers.js', /set-up changed/]] as const) {
    const r = affectedTests(dir, [file]);
    assert.equal(r.mode, 'all', file);
    assert.match(r.reasons[0]!, why);
  }
});

test('a command is limited to files only when that needs no guessing', () => {
  const narrow = (runner: string, body: string, command = 'npm run test') => narrowCommand({ runner, body, command }, ['test/a.test.js']);
  assert.equal(narrow('node:test', 'node --test --test-timeout=9 "test/**/*.test.js"'), 'node --test --test-timeout=9 "test/a.test.js"');
  assert.equal(narrow('node:test', 'node --import tsx --test test/'), null, 'an option with a separate value is not taken apart');
  assert.equal(narrow('node:test', 'npm run build && node --test'), null, 'a step before the tests must still run');
  assert.equal(narrow('vitest', 'vitest run'), 'npm run test -- "test/a.test.js"');
  assert.equal(narrow('jest', 'jest --ci', 'yarn test'), 'yarn test "test/a.test.js"');
  assert.equal(narrow('go', '', 'go test ./...'), 'go test ./test');
  assert.equal(narrow('pytest', '', 'python -m pytest'), 'python -m pytest "test/a.test.js"');
  assert.equal(narrow('playwright', 'playwright test'), null);
});

test('onecrew tests: --changed runs the reached files, select explains them, and evidence says it was partial', async () => {
  const dir = repo(FILES);
  const m = machine();
  execFileSync('git', ['checkout', '-qb', 'feat/x'], { cwd: dir });
  writeFileSync(join(dir, 'src/a.js'), 'export const a = 2;\n');
  const plan = await m.run(dir, 'tests', 'select');
  assert.equal(plan.code, 0, plan.text);
  assert.match(plan.text, /2 test file\(s\): test\/a\.test\.js, test\/b\.test\.js/);
  assert.match(plan.text, /src\/a\.js: 2 test file\(s\) reach it/);
  const ran = JSON.parse((await m.run(dir, 'tests', '--changed', '--json')).text) as { ok: boolean; partial: boolean; results: { suite: { files?: string[] }; attempts: { counts: { passed: number } }[] }[] };
  assert.deepEqual([ran.ok, ran.partial, ran.results[0]!.suite.files, ran.results[0]!.attempts[0]!.counts.passed], [true, true, ['test/a.test.js', 'test/b.test.js'], 2]);
  assert.match((await m.run(dir, 'tests', 'select')).text, /about [\d.]+s, from earlier runs/);
  assert.equal((JSON.parse((await m.run(dir, 'tests', '--all', '--json')).text) as typeof ran).results[0]!.attempts[0]!.counts.passed, 3);
});

test('onecrew tests flaky: a test that passed and failed on the same code is named', async () => {
  const flip = join(mkdtempSync(join(tmpdir(), 'crew-flip-')), 'state');
  const dir = repo({ ...FILES, 'test/a.test.js': `import test from 'node:test';\nimport { existsSync, rmSync, writeFileSync } from 'node:fs';\ntest('steady', () => {});\ntest('wobbly', () => { const f = ${JSON.stringify(flip)}; if (existsSync(f)) { rmSync(f); throw new Error('x'); } writeFileSync(f, '1'); });\n` });
  const m = machine();
  assert.match((await m.run(dir, 'tests', 'flaky')).text, /no flaky tests/);
  assert.equal((await m.run(dir, 'tests', '--all')).code, 0);
  assert.equal((await m.run(dir, 'tests', '--all')).code, 1);
  assert.deepEqual((JSON.parse((await m.run(dir, 'tests', 'flaky', '--json')).text) as { name: string; flips: number }[]).map((f) => [f.name, f.flips]), [['wobbly', 1]]);
});

test('a failure on changed code is not flaky, and a failed run that names no test proves nothing', () => {
  const suite = { id: 'x/test', project: 'x', dir: '.', tier: 'unit', command: '', runner: '', source: 'declared' } as const;
  const run = (change: string, exitCode: number, failed?: string[]): TestRun => ({ at: 0, change, selection: 'all', partial: false, notes: [], ok: !exitCode, results: [{ suite, status: exitCode ? 'fail' : 'pass', attempts: [{ exitCode, ms: 1, counts: null, tail: [], ...(failed ? { failed } : {}) }] }] });
  assert.deepEqual(flakyCases([run('one', 0), run('two', 1, ['a'])]), []);
  assert.deepEqual(flakyCases([run('one', 1, ['a']), run('one', 1, [])]), []);
  assert.deepEqual(flakyCases([run('one', 1, ['a']), run('one', 0)]).map((f) => f.name), ['a']);
});

test('failed test names are read from the output of common runners', () => {
  assert.deepEqual(failedCases('ok 1 - fine\nnot ok 2 - broken\nnot ok 3 - later # TODO'), ['broken', 'later']);
  assert.deepEqual(failedCases('✔ fine (1ms)\n✖ broken (2.5ms)\n✖ failing tests:\n'), ['broken']);
  assert.deepEqual(failedCases('FAILED tests/test_a.py::test_x - assert 1 == 2'), ['tests/test_a.py::test_x']);
  assert.deepEqual(failedCases('--- FAIL: TestAdd (0.00s)'), ['TestAdd']);
});

test('onecrew tests coverage: the floor is recorded, rises, and a drop fails until it is accepted', async () => {
  const dir = repo(FILES);
  const m = machine();
  const report = (pct: number) => { mkdirSync(join(dir, 'coverage'), { recursive: true }); writeFileSync(join(dir, 'coverage/coverage-summary.json'), JSON.stringify({ total: { lines: { pct }, branches: { pct: pct - 10 } } })); };
  const floor = () => JSON.parse(readFileSync(join(dir, '.onecrew/coverage.json'), 'utf8')) as { lines: number };
  assert.match((await m.run(dir, 'tests', 'coverage')).text, /no coverage report found/);
  report(80);
  assert.match((await m.run(dir, 'tests', 'coverage')).text, /the floor is now lines 80%, branches 70%/);
  report(75);
  const drop = await m.run(dir, 'tests', 'coverage');
  assert.equal(drop.code, 1);
  assert.match(drop.text, /coverage of lines fell to 75%, below the floor of 80%/);
  assert.equal(floor().lines, 80);
  assert.equal((await m.run(dir, 'tests', 'coverage', '--update')).code, 0);
  assert.equal(floor().lines, 75);
  report(90);
  await m.run(dir, 'tests', 'coverage');
  assert.equal(floor().lines, 90);
  rmSync(join(dir, 'coverage'), { recursive: true });
  writeFileSync(join(dir, 'lcov.info'), 'LF:200\nLH:150\nBRF:10\nBRH:5\n');
  assert.deepEqual(readCoverage(dir)?.coverage, { lines: 75, branches: 50 });
  assert.deepEqual(coverageFloor({ lines: 79.95 }, { lines: 80 }).drops, [], 'a tenth of a point is rounding, not a drop');
});
