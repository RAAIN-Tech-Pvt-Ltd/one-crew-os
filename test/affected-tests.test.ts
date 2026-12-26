// `tests --changed` runs only the test files a change reaches, and falls back to everything when it cannot tell.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { affectedTests, coverageFloor, failedCases, failedFiles, narrowCommand, readCoverage } from '../src/core/testing/affected.ts';
import { detectSuites, flakyCases, plan, type TestRun } from '../src/core/testing/tests.ts';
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
  assert.deepEqual(affectedTests(dir, ['README.md']), { mode: 'selected', tests: [], reasons: ['no code changed'], whole: [], picked: [] });
});

test('a note or a claim in the work map runs no test, and another file in its folder still counts', () => {
  const dir = repo({ ...FILES, '.work/queue.json': '{}\n', '.work/journal.jsonl': '\n', '.work/rates.json': '{}\n' });
  assert.deepEqual(affectedTests(dir, ['.work/queue.json', '.work/journal.jsonl']), { mode: 'selected', tests: [], reasons: ['no code changed'], whole: [], picked: [] });
  assert.equal(affectedTests(dir, ['.work/rates.json']).mode, 'all');
});

test('any doubt runs everything: code no test reaches, a data file, test helpers', () => {
  const dir = repo({ ...FILES, 'src/d.js': 'export const d = 1;\n', 'test/helpers.js': '' });
  for (const [file, why] of [['src/d.js', /no test reaches src\/d\.js/], ['data/rates.json', /no test reaches data\/rates\.json/], ['test/helpers.js', /no test reaches test\/helpers\.js/], ['vitest.config.js', /set-up changed/]] as const) {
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
  assert.equal(narrow('angular', 'ng test --watch=false'), 'npm run test -- --include="test/a.test.js"');
  assert.equal(narrow('flutter', '', 'flutter test'), 'flutter test "test/a.test.js"');
  assert.equal(narrow('vitest', 'vitest run --config web/vite.config.ts'), 'npm run test -- "test/a.test.js"');
});

test('onecrew tests: --changed runs the reached files, select explains them, and evidence says it was partial', async () => {
  const dir = repo(FILES);
  const m = machine({ CI: '', GITHUB_ACTIONS: '' });
  execFileSync('git', ['checkout', '-qb', 'feat/x'], { cwd: dir });
  writeFileSync(join(dir, 'src/a.js'), 'export const a = 2;\n');
  const plan = await m.run(dir, 'tests', 'select');
  assert.equal(plan.code, 0, plan.text);
  assert.match(plan.text, /3 test file\(s\): test\/a\.test\.js, test\/b\.test\.js, test\/c\.test\.js/);
  assert.match(plan.text, /test\/c\.test\.js not reached by the change, run in turn/);
  assert.match(plan.text, /src\/a\.js: 2 test file\(s\) reach it/);
  const ran = JSON.parse((await m.run(dir, 'tests', '--changed', '--json')).text) as { ok: boolean; partial: boolean; results: { suite: { files?: string[] }; attempts: { counts: { passed: number } }[] }[] };
  assert.deepEqual([ran.ok, ran.partial, ran.results[0]!.suite.files, ran.results[0]!.attempts[0]!.counts.passed], [true, true, ['test/a.test.js', 'test/b.test.js', 'test/c.test.js'], 3]);
  assert.match((await m.run(dir, 'tests', 'select')).text, /nothing: its 2 chosen test file\(s\) still hold/);
  writeFileSync(join(dir, 'src/a.js'), 'export const a = 3;\n');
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

const names = (dir: string, changed: string[], o = {}): string[] => { const r = affectedTests(dir, changed, o); assert.equal(r.mode, 'selected', r.reasons.join('; ')); return r.tests; };

test('Python follows imports through packages, a src layout, relative imports and conftest.py', () => {
  const dir = repo({
    'api/pyproject.toml': '[project]\nname = "api"\n',
    'api/src/shop/__init__.py': '', 'api/src/shop/prices.py': 'RATE = 1\n',
    'api/src/shop/orders.py': 'from .prices import RATE\n',
    'api/src/shop/routes/__init__.py': '', 'api/src/shop/routes/cart.py': 'from shop import (\n    orders,  # the order book\n)\n',
    'api/src/shop/login.py': 'import json\n',
    'api/tests/test_prices.py': 'def test_a(): pass\n',
    'api/tests/test_cart.py': 'from shop.routes.cart import orders\n',
    'api/tests/web/conftest.py': 'import shop.login\n', 'api/tests/web/test_page.py': 'def test_p(): pass\n',
  });
  assert.deepEqual(names(dir, ['api/src/shop/prices.py']), ['api/tests/test_cart.py', 'api/tests/test_prices.py'], 'the test named after the module and the one two imports away');
  assert.deepEqual(names(dir, ['api/src/shop/login.py']), ['api/tests/web/test_page.py'], 'a conftest.py serves the tests under its folder');
});

test('Dart follows package and relative imports; an Angular template belongs to its component; tsconfig paths resolve', () => {
  const app = repo({
    'app/pubspec.yaml': 'name: shop_app\n', 'app/lib/model.dart': 'class A {}\n', 'app/lib/page.dart': "import 'model.dart';\n", 'app/lib/other.dart': '',
    'app/test/page_test.dart': "import 'package:shop_app/page.dart';\n", 'app/test/other_test.dart': "import 'package:shop_app/other.dart';\n",
  });
  assert.deepEqual(names(app, ['app/lib/model.dart']), ['app/test/page_test.dart']);
  const web = repo({
    'web/tsconfig.json': '{ // the app\n "compilerOptions": { "baseUrl": "./", "paths": { "@core/*": ["src/core/*"], }, }, }\n',
    'web/src/core/cart.ts': 'export const cart = 1;\n',
    'web/src/page.component.ts': "import { cart } from '@core/cart';\n@Component({ templateUrl: './page.component.html', styleUrl: './page.component.scss' })\nexport class Page { c = cart; }\n",
    'web/src/page.component.html': '<p></p>\n', 'web/src/page.component.scss': 'p {}\n',
    'web/src/page.component.spec.ts': "import { Page } from './page.component';\n", 'web/src/other.spec.ts': '',
  });
  for (const f of ['web/src/core/cart.ts', 'web/src/page.component.html', 'web/src/page.component.scss']) assert.deepEqual(names(web, [f]), ['web/src/page.component.spec.ts'], f);
});

test('a helper, or a program a test starts by its path, leads on to the tests that use it', () => {
  const dir = repo({ 'bin/run.js': "import './../src/a.js';\n", 'src/a.js': '', 'test/helpers.js': "export const cli = join(root, '..', 'bin', 'run.js');\n", 'test/one.test.js': "import { cli } from './helpers.js';\n", 'test/two.test.js': '' });
  assert.deepEqual(names(dir, ['src/a.js']), ['test/one.test.js']);
  assert.deepEqual(names(dir, ['test/helpers.js']), ['test/one.test.js']);
});

test('a test that could list the changed file runs, and is listed with that reason', () => {
  const dir = repo({ ...FILES, 'test/names.test.js': "import { readdirSync } from 'node:fs';\nreaddirSync('src');\n" });
  const r = affectedTests(dir, ['src/c.js']);
  assert.deepEqual(r.tests, ['test/c.test.js', 'test/names.test.js']);
  assert.match(r.reasons.join('\n'), /1 test file\(s\) list the source tree and could read a changed file: test\/names\.test\.js/);
});

test('sensitive paths run the whole suite and are named; paths without tests on purpose are named and run nothing', () => {
  const dir = repo({ ...FILES, 'src/auth/login.js': '', 'test/login.test.js': "import '../src/auth/login.js';\n", 'demo/film.js': '' });
  const r = affectedTests(dir, ['src/auth/login.js']);
  assert.equal(r.mode, 'all');
  assert.match(r.reasons[0]!, /src\/auth\/login\.js matches \*\*\/auth\/\*\*/);
  assert.deepEqual(names(dir, ['src/auth/login.js'], { escalate: ['src/pay/**'] }), ['test/login.test.js'], 'the repository\'s own list replaces the built-in one');
  assert.equal(affectedTests(dir, ['demo/film.js']).mode, 'all');
  const film = affectedTests(dir, ['demo/film.js'], { untested: ['demo/**'] });
  assert.deepEqual([film.mode, film.tests], ['selected', []]);
  assert.match(film.reasons.join(), /demo\/film\.js/);
});

test('a limit on links keeps the near tests, and goes further only for a file that would have none', () => {
  const dir = repo({
    'src/a.js': '', 'src/b.js': "import './a.js';\n", 'src/c.js': "import './b.js';\n", 'src/d.js': "import './c.js';\n",
    'test/near.test.js': "import '../src/a.js';\n", 'test/far.test.js': "import '../src/d.js';\n",
  });
  assert.deepEqual(names(dir, ['src/a.js']), ['test/far.test.js', 'test/near.test.js']);
  assert.deepEqual(names(dir, ['src/a.js'], { steps: 2 }), ['test/near.test.js']);
  assert.deepEqual(names(dir, ['src/b.js'], { steps: 1 }), ['test/far.test.js']);
});

const TWO = {
  'web/package.json': '{"name":"web","type":"module","scripts":{"test":"node --test \\"test/*.test.js\\""}}\n', 'web/src/a.js': '', 'web/test/a.test.js': "import '../src/a.js';\n", 'web/test/b.test.js': '',
  'api/package.json': '{"name":"api","type":"module","scripts":{"test":"node --test \\"test/*.test.js\\""}}\n', 'api/src/x.js': '', 'api/test/x.test.js': "import '../src/x.js';\n",
};

test('CI, the settings folder, a lockfile and a file outside every project run every suite; one project\'s doubt leaves the other narrowed', () => {
  const dir = repo({ ...TWO, '.github/workflows/ci.yml': 'on: push\n', '.onecrew/standards.json': '{}\n', 'db/001.sql': 'select 1;\n', 'web/data.json': '{}\n' });
  const all = detectSuites(dir);
  assert.deepEqual(all.map((s) => s.id).sort(), ['api/test', 'web/test']);
  const p = (...files: string[]) => plan(dir, all, 'changed', { base: 'main', branch: 'feat/x', previouslyFailing: [], files });
  for (const f of ['.github/workflows/ci.yml', '.onecrew/standards.json', 'app/pubspec.lock', 'pom.xml', 'requirements-dev.txt', 'db/001.sql']) {
    const r = p(f);
    assert.deepEqual([r.suites.length, r.suites.some((s) => s.files), r.owed], [2, false, true], f);
  }
  assert.deepEqual(p('.github/ISSUE_TEMPLATE/bug.md').suites, [], 'a document is not CI');
  const mixed = Object.fromEntries(p('web/data.json', 'api/src/x.js').suites.map((s) => [s.id, s.files]));
  assert.deepEqual(mixed, { 'web/test': undefined, 'api/test': ['test/x.test.js'] });
});

test('a deleted or renamed file runs its project\'s suite, and a run without a suite for changed code fails', async () => {
  const dir = repo({ ...TWO, 'tools/x.sh': 'true\n' });
  const m = machine();
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  g('checkout', '-qb', 'feat/x');
  g('mv', 'web/src/a.js', 'web/src/renamed.js');
  g('commit', '-qm', 'move');
  const plan = JSON.parse((await m.run(dir, 'tests', 'select', '--json')).text) as { suites: { id: string; files?: string[] }[]; notes: string[] };
  assert.deepEqual(plan.suites.map((s) => [s.id, s.files]), [['web/test', undefined]]);
  assert.match(plan.notes.join('\n'), /web\/src\/a\.js was deleted or moved/);

  const bare = repo({ 'src/a.js': '', 'README.md': 'x\n' });
  execFileSync('git', ['checkout', '-qb', 'feat/x'], { cwd: bare });
  writeFileSync(join(bare, 'README.md'), 'y\n');
  assert.equal((await m.run(bare, 'tests', '--changed')).code, 0, 'documents need no suite');
  writeFileSync(join(bare, 'src/a.js'), 'export {};\n');
  const text = await m.run(bare, 'tests', '--changed');
  assert.deepEqual([text.code, /nothing was proven/.test(text.text)], [1, true]);
  assert.equal((await m.run(bare, 'tests', '--changed', '--json')).code, 1);
});

test('a suite that failed runs its failing files again beside the ones the change reaches, and all of it when they are unknown', () => {
  const dir = repo({ 'package.json': '{"name":"x","scripts":{"test":"node --test \\"test/*.test.js\\""}}\n', 'a.js': '1;\n', 'test/a.test.js': "import '../a.js';\n", 'test/b.test.js': '1;\n', 'test/c.test.js': '1;\n' });
  const all = detectSuites(dir);
  const id = all[0]!.id;
  const files = (changed: string[], failing?: string[]) => plan(dir, all, 'changed', { base: 'main', branch: 'feat/x', previouslyFailing: [id], ...(failing ? { failingFiles: { [id]: failing } } : {}), files: changed }).suites[0]!.files;
  assert.deepEqual(files(['a.js'], ['test/b.test.js']), ['test/a.test.js', 'test/b.test.js']);
  assert.deepEqual(files([], ['test/b.test.js']), ['test/b.test.js']);
  assert.equal(files(['a.js']), undefined, 'unknown: the whole suite');
  assert.equal(files(['a.js'], ['test/gone.test.js']), undefined, 'a failing file that is gone: the whole suite');
});

test('the failing files are read from each runner, and only when they account for every failure', () => {
  assert.deepEqual(failedFiles('test at test/a.test.ts:10:1\n✖ x (1ms)\ntest at test/a.test.ts:20:1\ntest at test/b.test.ts:1:1\n', '/r', 3), ['test/a.test.ts', 'test/b.test.ts']);
  assert.deepEqual(failedFiles('FAILED tests/a_test.py::test_x - assert\nERROR tests/b.py\n', '/r', 2), ['tests/a_test.py', 'tests/b.py']);
  assert.deepEqual(failedFiles(' FAIL  src/a.test.ts > x\n FAIL  |web| src/b.spec.tsx > y\n', '/r', 2), ['src/a.test.ts', 'src/b.spec.tsx']);
  assert.deepEqual(failedFiles('Failing tests:\n  /r/test/a_test.dart: works\n', '/r', 1), ['test/a_test.dart']);
  assert.equal(failedFiles('test at test/a.test.ts:10:1\n', '/r', 2), null);
  assert.equal(failedFiles('it broke', '/r', undefined), null);
});

test('a test that lists files runs for a file it could read, and not when it lists a folder it made', () => {
  const filler = Object.fromEntries([1, 2, 3, 4].map((n) => [`test/other${n}.test.js`, '1;\n']));
  const dir = repo({
    'package.json': '{"name":"x"}\n', 'src/a.js': '1;\n', 'docs/x.yaml': 'x: 1\n', 'test/a.test.js': "import '../src/a.js';\n", ...filler,
    'test/temp.test.js': "readdirSync(mkdtempSync('x'));\n",
    'test/src.test.js': "readdirSync(join(import.meta.dirname, '..', 'src'));\n",
    'test/js.test.js': "readdirSync(join(import.meta.dirname, '..')).filter((f) => f.endsWith('.js'));\n",
    'test/yaml.test.js': "readdirSync(join(import.meta.dirname, '..')).filter((f) => /\\.ya?ml$/.test(f));\n",
    'test/all.test.js': "execSync('git ls-files');\n",
  });
  assert.deepEqual(affectedTests(dir, ['src/a.js']).tests, ['test/a.test.js', 'test/all.test.js', 'test/js.test.js', 'test/src.test.js']);
  const yaml = affectedTests(dir, ['docs/x.yaml', 'src/a.js']).picked;
  assert.ok(yaml.includes('test/yaml.test.js') && !yaml.includes('test/temp.test.js'), yaml.join());
});
