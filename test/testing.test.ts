import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { advise, detectSuites, parseCounts, plan, runSuites } from '../src/core/testing/tests.ts';
import type { Runner, Suite } from '../src/core/testing/tests.ts';

function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'crew-tests-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

test('counts are read from the output of common runners', () => {
  assert.deepEqual(parseCounts('ℹ tests 3\nℹ pass 2\nℹ fail 1\nℹ skipped 0\nℹ todo 1'), { passed: 2, failed: 1, skipped: 1 });
  assert.deepEqual(parseCounts('Tests:       1 failed, 2 skipped, 10 passed, 13 total'), { passed: 10, failed: 1, skipped: 2 });
  assert.deepEqual(parseCounts('      Tests  10 passed | 1 failed (11)'), { passed: 10, failed: 1, skipped: 0 });
  assert.deepEqual(parseCounts('===== 3 failed, 10 passed, 1 skipped in 0.12s ====='), { passed: 10, failed: 3, skipped: 1 });
  assert.deepEqual(parseCounts('test result: ok. 5 passed; 0 failed; 1 ignored; 0 measured\ntest result: ok. 2 passed; 1 failed; 0 ignored'), { passed: 7, failed: 1, skipped: 1 });
  assert.deepEqual(parseCounts('ok  \tgithub.com/x/a\t0.1s\nFAIL\tgithub.com/x/b\t0.2s\n?   \tgithub.com/x/c\t[no test files]'), { passed: 1, failed: 1, skipped: 1 });
  assert.deepEqual(parseCounts('Passed!  - Failed:     0, Passed:    12, Skipped:     1, Total:    13'), { passed: 12, failed: 0, skipped: 1 });
  assert.deepEqual(parseCounts('00:02 +12 -1: Some tests failed.'), { passed: 12, failed: 1, skipped: 0 });
  assert.equal(parseCounts('nothing recognizable'), null);
});

test('test suites are found from what each project declares, by tier, without running anything', () => {
  const root = tree({
    'web/package.json': JSON.stringify({ scripts: { test: 'vitest run', 'test:e2e': 'playwright test', 'test:watch': 'vitest', dev: 'vite' } }),
    'api/pyproject.toml': '[tool.pytest.ini_options]\n', 'api/tests/test_x.py': '',
    'svc/go.mod': 'module x',
    'package.json': JSON.stringify({ scripts: { 'test:integration': 'node --test it/', lint: 'eslint .' } }),
  });
  const s = detectSuites(root);
  const by = (id: string) => s.find((x) => x.id === id);
  assert.equal(by('web/test')?.runner, 'vitest');
  assert.equal(by('web/test')?.tier, 'unit');
  assert.equal(by('web/test:e2e')?.tier, 'e2e');
  assert.equal(by('web/test:watch'), undefined, 'a watcher is not a test run');
  assert.equal(by('api/pytest')?.source, 'standard');
  assert.equal(by('svc/go-test')?.runner, 'go');
  assert.equal(by('repo/test:integration')?.tier, 'integration');
  assert.ok(!s.some((x) => x.id.endsWith('/lint')));
});

const suite = (id: string, dir: string, tier: Suite['tier'] = 'unit'): Suite => ({ id, project: id.split('/')[0] as string, dir, tier, command: 'x', runner: 'script', source: 'declared' });

test('changed-only selection runs affected projects, keeps the safeguards, and says it is partial', () => {
  const root = tree({ 'web/a': '', 'api/a': '' });
  const all = [suite('web/test', join(root, 'web')), suite('api/test', join(root, 'api')), suite('web/e2e', join(root, 'web'), 'e2e')];
  const base = { base: 'main', branch: 'feat/x', previouslyFailing: [] as string[] };
  const p = plan(root, all, 'changed', { ...base, files: ['web/src/app.ts', 'README.md'] });
  assert.deepEqual(p.suites.map((x) => x.id), ['web/test', 'web/e2e']);
  assert.equal(p.partial, true);
  assert.ok(p.notes.some((n) => /partial/.test(n)));
  assert.deepEqual(plan(root, all, 'changed', { ...base, files: ['web/a.ts'], previouslyFailing: ['api/test'] }).suites.map((x) => x.id), ['web/test', 'api/test', 'web/e2e']);
  assert.equal(plan(root, all, 'changed', { ...base, files: ['package-lock.json'] }).suites.length, 3, 'shared configuration runs everything');
  assert.equal(plan(root, all, 'changed', { ...base, branch: 'main', files: ['web/a.ts'] }).suites.length, 3, 'the base branch runs everything');
  assert.deepEqual(plan(root, all, 'e2e', base).suites.map((x) => x.id), ['web/e2e']);
});

test('a pass after a retry is flaky, never a clean pass; retries happen only when configured', async () => {
  let n = 0;
  const flaky: Runner = async () => ({ exitCode: n++ === 0 ? 1 : 0, output: 'ℹ pass 1\nℹ fail 0', ms: 5 });
  const [r] = await runSuites([suite('web/test', '.')], { retries: 2, runner: flaky });
  assert.equal(r?.status, 'flaky');
  assert.equal(r?.attempts.length, 2);
  n = 0;
  const [once] = await runSuites([suite('web/test', '.')], { runner: flaky });
  assert.equal(once?.status, 'fail', 'no retry unless configured');
  const [ok] = await runSuites([suite('web/test', '.')], { retries: 2, runner: async () => ({ exitCode: 0, output: 'ℹ pass 4\nℹ fail 0', ms: 1 }) });
  assert.equal(ok?.status, 'pass');
  assert.deepEqual(ok?.attempts[0]?.counts, { passed: 4, failed: 0, skipped: 0 });
});

test('the advisor suggests the narrowest tier that proves a change', () => {
  assert.equal(advise(['README.md']).tier, 'none');
  assert.equal(advise(['package-lock.json', 'src/a.ts']).tier, 'all');
  assert.equal(advise(['web/src/Button.tsx']).tier, 'e2e');
  assert.equal(advise(['api/migrations/001.sql']).tier, 'integration');
  assert.equal(advise(['lib/math.ts']).tier, 'changed');
});

test('a script that promotes or deploys to a test environment is never run as a test', () => {
  const root = tree({ 'package.json': JSON.stringify({ scripts: { 'promote-dev-to-test': 'node p.js', 'deploy:test': 'node d.js', 'copy-to-test': 'node c.js', 'release-test': 'node r.js', 'api:test': 'node --test' } }) });
  assert.deepEqual(detectSuites(root).map((s) => s.id.split('/')[1]), ['api:test']);
});
