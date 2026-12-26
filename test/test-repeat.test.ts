// A small edit after a long run repeats only the test files it reaches; a failure, a flaky file and any doubt run again.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { snapshot } from '../src/core/changes.ts';
import { defaultOptions, saveOptions } from '../src/core/standards/options.ts';
import { runHook } from '../src/core/standards/hooks.ts';
import { gitWrites } from '../src/core/standards/shell.ts';
import { failedFiles } from '../src/core/testing/affected.ts';
import { Ledger, readLedger, treeOf, type LedgerOptions } from '../src/core/testing/ledger.ts';
import { together } from '../src/core/testing/passes.ts';
import { sinceLast } from '../src/core/testing/repeat.ts';
import { formatTestReport, testReport } from '../src/core/testing/report.ts';
import { commandsOf, parseCounts, recordRun, runSuites, type Attempt, type Plan, type Suite, type TestRun } from '../src/core/testing/tests.ts';
import { machine, repo } from './module-helpers.ts';

const NAMES = ['a', 'b', 'c', 'd'];
const FILES = {
  'package.json': '{"name":"t","type":"module","scripts":{"test":"node --test \\"test/*.test.js\\""}}\n',
  ...Object.fromEntries(NAMES.map((n) => [`src/${n}.js`, `export const ${n} = 1;\n`])),
  ...Object.fromEntries(NAMES.map((n) => [`test/${n}.test.js`, `import test from 'node:test';\nimport { ${n} } from '../src/${n}.js';\ntest('${n}', () => { if (${n} < 1) throw new Error('no'); });\n`])),
};
const suite = (dir: string, more: Partial<Suite> = {}): Suite => ({ id: 't/test', project: 't', dir, tier: 'unit', command: 'npm run test', runner: 'node:test', body: 'node --test "test/*.test.js"', source: 'declared', ...more });
const ran = (exitCode: number, files?: string[]): Attempt => ({ exitCode, ms: 1000, counts: null, tail: [], ...(files ? { files } : {}) });
const of = (...names: string[]) => names.map((n) => `test/${n}.test.js`);
const plain = (p: string) => p;

function ledger(dir: string, more: Partial<LedgerOptions> = {}): Ledger {
  return new Ledger(dir, { file: join(dir, '.git/files.json'), tools: () => 'v1', reached: (changed) => new Set(changed.map((f) => f.replace('src/', 'test/').replace('.js', '.test.js'))), ...more });
}
function record(dir: string, attempts: Attempt[], names = NAMES, s = suite(dir)): void {
  ledger(dir).record([{ suite: { ...s, files: of(...names) }, status: 'pass', attempts }], () => null);
}
const holds = (dir: string, more: Partial<LedgerOptions> = {}) => [...ledger(dir, more).holds(suite(dir), of(...NAMES), plain)].sort();

test('a file\'s pass holds until something that reaches it, its tools or everything changes', () => {
  const dir = repo(FILES);
  record(dir, [ran(0)]);
  assert.deepEqual(holds(dir), of(...NAMES));
  writeFileSync(join(dir, 'src/a.js'), 'export const a = 2;\n');
  assert.deepEqual(holds(dir), of('b', 'c', 'd'));
  assert.deepEqual(holds(dir, { tools: () => 'v2' }), []);
  assert.deepEqual(holds(dir, { reached: () => null }), [], 'a change that can reach any test');
});

test('a failed run keeps the files that passed only when the output names every failure and the run went on', () => {
  const dir = repo(FILES);
  record(dir, [ran(1)]);
  assert.deepEqual(holds(dir), []);
  record(dir, [ran(1, of('b'))], NAMES, suite(dir, { command: 'npx vitest run --bail 1' }));
  assert.deepEqual(holds(dir), [], 'it stopped at the first failure');
  record(dir, [ran(1, of('b'))]);
  assert.deepEqual(holds(dir), of('a', 'c', 'd'));
  assert.deepEqual(ledger(dir).failedFirst(suite(dir), of(...NAMES))[0], 'test/b.test.js');
});

test('a file that failed and passed on the same code is flaky, and runs until it passes on another', () => {
  const dir = repo(FILES);
  record(dir, [ran(1, of('b')), ran(0)]);
  assert.deepEqual(holds(dir), of('a', 'c', 'd'));
  assert.equal(readLedger(join(dir, '.git/files.json'))['t/test']!['test/b.test.js']!.flakes, 1);
  writeFileSync(join(dir, 'src/c.js'), 'export const c = 2;\n');
  record(dir, [ran(0)]);
  assert.deepEqual(holds(dir), of(...NAMES));
});

test('a file saved during the run records nothing, and the index is left alone', () => {
  const dir = repo(FILES);
  const during = ledger(dir);
  writeFileSync(join(dir, 'new.js'), '');
  during.record([{ suite: { ...suite(dir), files: of('a') }, status: 'pass', attempts: [ran(0)] }], () => null);
  assert.deepEqual(holds(dir), []);
  assert.ok(treeOf(dir));
  assert.match(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }), /^\?\? new\.js/);
});

test('an edit that keeps the size, in the second the file was staged, is seen', () => {
  const dir = repo(FILES);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  const [file, index, second] = [join(dir, 'src/c.js'), join(dir, '.git/index'), new Date('2026-01-01T00:00:00Z')];
  git('config', 'core.trustctime', 'false');
  utimesSync(file, second, second);
  git('add', '-A');
  utimesSync(index, second, second);
  const [before, base] = [treeOf(dir), snapshot(dir)];
  writeFileSync(file, 'export const c = 2;\n');
  utimesSync(file, second, second);
  assert.notEqual(treeOf(dir), before);
  assert.deepEqual(Object.keys(base.dirty), []);
  assert.deepEqual(Object.keys(snapshot(dir).dirty), ['src/c.js']);
});

test('files the change does not reach take turns, longest waiting first', () => {
  const dir = repo(FILES);
  record(dir, [ran(0)], ['b']);
  const chosen: Plan = { suites: [suite(dir, { files: of('a'), command: 'x', original: 'npm run test' })], skipped: [], partial: true, notes: [] };
  const one = sinceLast(dir, chosen, [suite(dir)], ledger(dir), 2).suites[0]!;
  assert.deepEqual([one.files, one.turn], [of('a', 'c', 'd'), of('c', 'd')], 'b passed on these very files');
  assert.equal(sinceLast(dir, chosen, [suite(dir)], ledger(dir), 0).suites[0]!.files!.length, 1);
});

test('through the command: a follow-up edit runs one file, an unchanged one runs none, and a gap is reported', async () => {
  const dir = repo({ ...FILES, 'test/d.test.js': "import test from 'node:test';\nimport { d } from '../src/d.js';\ntest('d', async () => { const n = 'a'; const m = await import(['..', 'src', `${n}.js`].join('/')); if (m.a > 8 * d) throw new Error('no'); });\n" });
  execFileSync('git', ['checkout', '-qb', 'work'], { cwd: dir });
  const m = machine({ CI: '', GITHUB_ACTIONS: '' });
  const set = (n: string, v: number) => writeFileSync(join(dir, `src/${n}.js`), `export const ${n} = ${v};\n`);
  for (const n of ['a', 'b', 'c']) set(n, 2);
  const first = await m.run(dir, 'tests');
  assert.match(first.text, /4 passed, 0 failed[\s\S]*test\/d\.test\.js not reached by the change, run in turn/);
  set('a', 3);
  const second = await m.run(dir, 'tests');
  assert.match(second.text, /2 passed, 0 failed[\s\S]*2 of 3 chosen test file\(s\) reused/);
  const third = await m.run(dir, 'tests');
  assert.match(third.text, /reused repo\/test[\s\S]*0 passed, 1 reused/);
  assert.equal(third.code, 0);
  assert.match((await m.run(dir, 'tests', '--no-cache')).text, /3 passed, 0 failed/);

  // d.test.js reads a.js by a name built at run time, which the choice cannot see.
  set('a', 9);
  const gap = await m.run(dir, 'tests');
  assert.equal(gap.code, 1, gap.text);
  assert.match(gap.text, /the choice of tests has a gap or they were broken before: test\/d\.test\.js/);
  assert.match((await m.run(dir, 'tests', 'report')).text, /Failing when last run\n\s+repo\/test: test\/d\.test\.js[\s\S]*a gap in the choice[^\n]*\n\s+test\/d\.test\.js/);
  rmSync(dir, { recursive: true, force: true });
});

test('the report names a suite that grows, and flaky files', () => {
  const run = (ms: number): TestRun => ({ at: 1, selection: 'all', partial: false, notes: [], ok: true, results: [{ suite: suite('/x'), status: 'pass', attempts: [{ ...ran(0), ms }] }] });
  const e = { ok: true, at: 1, tree: '', tools: '', runs: 4, failures: 2, flakes: 2 };
  const r = testReport([...Array.from({ length: 5 }, () => run(10_000)), ...Array.from({ length: 5 }, () => run(20_000))], { 't/test': { 'test/a.test.js': e } });
  assert.equal(r.suites[0]!.growing, true);
  assert.match(formatTestReport(r), /GROWING, from 10\.0s[\s\S]*t\/test: test\/a\.test\.js  2 time\(s\) in 4 runs/);
  assert.match(formatTestReport(testReport([], {})), /No test runs/);
});

test('the longest folder starts first', async () => {
  const order: number[] = [];
  await together([1, 9, 5], String, 1, async (n) => { order.push(n); }, (n) => n);
  assert.deepEqual(order, [9, 5, 1]);
});

test('turning the git hooks off is seen, and a message that mentions it is not', () => {
  const skips = (line: string) => gitWrites(line, process.cwd()).some((w) => w.skipsHooks);
  for (const line of ['git commit --no-verify -m x', 'git commit -nm x', 'git commit -an -m x', 'git push --no-verify', 'git -c core.hooksPath=/dev/null commit -m x', 'npm t && git push origin dev --no-verify']) assert.ok(skips(line), line);
  for (const line of ['git commit -m "--no-verify is refused"', 'git commit -m --no-verify', 'git commit -mnote', 'git push -n', 'git commit --amend', 'git commit -F notes.txt', 'git push origin new']) assert.ok(!skips(line), line);
});

test('the hook refuses --no-verify, and a whole suite by hand once it is known to be long', async () => {
  const dir = repo(FILES);
  saveOptions(dir, defaultOptions('demo'));
  const before = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = machine().home;
  try {
    const run = (command: string) => runHook('verify-commit', JSON.stringify({ cwd: dir, tool_name: 'Bash', tool_input: { command } }), {}, dir);
    assert.match((await run('git commit --no-verify -m x')).stderr ?? '', /turns off the git hooks/);
    assert.equal((await run('npm test')).code, 0, 'never measured');
    const timed = (ms: number) => recordRun(dir, { at: 1, selection: 'all', partial: false, notes: [], ok: true, results: [{ suite: suite(dir, { id: 'repo/test' }), status: 'pass', attempts: [{ ...ran(0), ms }] }] });
    timed(5000);
    assert.equal((await run('npm test')).code, 0, 'short');
    for (let i = 0; i < 5; i++) timed(300_000);
    for (const line of ['npm test', 'cd . && npm run test 2>&1 | tail -5', 'CI=1 node --test "test/*.test.js"']) assert.match((await run(line)).stderr ?? '', /onecrew tests --changed/, line);
    for (const line of ['node --test test/a.test.js', 'onecrew tests --all', 'echo "npm test"']) assert.equal((await run(line)).code, 0, line);
  } finally { if (before === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = before; }
});

test('node:test output written as TAP is counted, and names the files that failed', () => {
  const tap = "TAP version 13\nok 1 - a\nnot ok 2 - d\n  ---\n  location: '/x/test/d.test.js:4:1'\n  ...\n# tests 2\n# pass 1\n# fail 1\n# skipped 0\n# todo 0\n";
  assert.deepEqual(parseCounts(tap), { passed: 1, failed: 1, skipped: 0 });
  assert.deepEqual(failedFiles(tap, '/x', 1), ['test/d.test.js']);
});

test('a change that reaches more files than one command can name runs them in parts, and every part counts', async () => {
  const files = Array.from({ length: 40 }, (_, i) => `test/m${i}.test.js`);
  const s: Suite = { id: 'repo/test', project: 'repo', dir: '/w', tier: 'unit', runner: 'node:test', body: 'node --test test/*.test.js', original: 'npm run test', source: 'declared', files, command: `node --test ${files.map((f) => JSON.stringify(f)).join(' ')}` };
  assert.deepEqual(commandsOf(s, 10_000), [s.command]);
  const parts = commandsOf(s, 200);
  assert.ok(parts.length > 1 && parts.every((c) => c.length <= 200 && c.startsWith('node --test ')));
  assert.deepEqual(parts.flatMap((c) => [...c.matchAll(/"([^"]+)"/g)].map((m) => m[1])), files, 'each file is run once');
  const many: Suite = { ...s, files: Array.from({ length: 6000 }, (_, i) => `test/module-${i}.test.js`), command: 'x'.repeat(200_000) };
  let n = 0;
  const [r] = await runSuites([many], { runner: async () => (n++ === 0
    ? { exitCode: 1, ms: 5, output: `test at test/module-3.test.js:1:1\n✖ three\nℹ pass 9\nℹ fail 1\nℹ skipped 0\n` }
    : { exitCode: 0, ms: 5, output: 'ℹ pass 10\nℹ fail 0\nℹ skipped 0\n' }) });
  assert.ok(n > 1, 'the parts after a failed one still run');
  assert.equal(r!.status, 'fail');
  assert.deepEqual([r!.attempts[0]!.counts, r!.attempts[0]!.files, r!.attempts[0]!.ms], [{ passed: 9 + 10 * (n - 1), failed: 1, skipped: 0 }, ['test/module-3.test.js'], 5 * n]);
});
