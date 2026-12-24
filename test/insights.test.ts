// Each view finds what it should, explains nothing away, and never opens a real environment file.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { commentAt, envVars, hotspots, insights, leftovers, sizes, skippedTests, suppressions } from '../src/core/tools/insights.ts';
import type { Report } from '../src/core/tools/report.ts';
import { todos } from '../src/core/tools/toolbox.ts';

function repo(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'crew-insight-'));
  const git = (date: string, ...a: string[]): void => {
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd: dir, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  };
  const write = (more: Record<string, string>): void => {
    for (const [f, text] of Object.entries(more)) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), text);
    }
  };
  const commit = (message: string, more: Record<string, string> = {}, date = new Date().toISOString()): void => {
    write(more);
    git(date, 'add', '-A');
    git(date, 'commit', '-q', '-m', message);
  };
  git(new Date().toISOString(), 'init', '-q', '-b', 'main');
  commit('first', files);
  return { dir, commit };
}

const text = (r: Report): string => r.rows.map((x) => `${x.level} ${x.label} ${x.detail ?? ''}`).join('\n');
// Built up so that this repository's own insights do not count the examples.
const ONLY = ['it', 'only'].join('.');
const SKIP = ['it', 'skip'].join('.');
const IGNORE = ['@ts', 'ignore'].join('-');
const NOLINT = ['eslint', 'disable-next-line'].join('-');

test('leftovers: markers and focused tests fail, breakpoints warn, quoted text is left alone', () => {
  const { dir } = repo({
    'a.js': `const s = "debugger;";\n  debugger;\nconsole.log(s);\n`,
    'a.test.js': `${ONLY}('x', () => {});\n`,
    'b.py': 'breakpoint()\n',
    'm.txt': `${'<'.repeat(7)} HEAD\nx\n${'='.repeat(7)}\ny\n${'>'.repeat(7)} other\n`,
  });
  const r = leftovers(dir);
  assert.match(text(r), /fail 1 file\(s\) with merge conflict markers m\.txt:1/);
  assert.match(text(r), /fail 1 focused test\(s\) a\.test\.js:1/);
  assert.match(text(r), /warn 2 breakpoint\(s\) or dump\(s\) in shipped code a\.js:2, b\.py:1/);
  assert.match(text(r), /console\.log or console\.debug in 1 non-test file/);
});

test('suppressions and skips are listed only when nobody wrote down why', () => {
  const { dir } = repo({
    'a.ts': [`// ${IGNORE}`, 'x();', `// ${IGNORE} the library types are wrong`, 'y();', `// ${NOLINT} no-console`, 'z();', `// ${NOLINT} no-console -- the user asked for output`, 'w();', '// the vendor sends numbers here', `// ${IGNORE}`, 'v();', `const doc = "// ${IGNORE}";`].join('\n'),
    'a.test.ts': [`${SKIP}('a', () => {});`, '// waits for the new API', `${SKIP}('b', () => {});`].join('\n'),
    'test_a.py': '@pytest.mark.skip\ndef test_a(): pass\n@pytest.mark.skip(reason="no network")\ndef test_b(): pass\n',
  });
  const s = suppressions(dir);
  assert.match(text(s), /info 5 silenced warning\(s\)/);
  assert.match(text(s), /warn 2 of \d+ [a-z ]+\(s\) with no reason given a\.ts:1, a\.ts:5/);
  const k = skippedTests(dir);
  assert.match(text(k), /info 4 skipped test\(s\)/);
  assert.match(text(k), /warn 2 of \d+ [a-z ]+\(s\) with no reason given a\.test\.ts:1, test_a\.py:1/);
  assert.equal(commentAt('const url = "http://x"; // real'), 24);
});

test('environment variables are compared with the example file, and real env files are not read', () => {
  const { dir } = repo({
    'app.js': 'const a = process.env.API_URL;\nconst b = process.env["SECRET_NAME"];\nconst c = process.env.PATH;\n',
    'w.py': 'import os\nos.getenv("WORKER_COUNT")\n',
    '.env.example': 'API_URL=\n# WORKER_COUNT=2\nOLD_ONE=\n',
    '.env': 'ONLY_IN_THE_REAL_FILE=value-that-must-not-appear\n',
  });
  const r = envVars(dir);
  assert.match(text(r), /info 3 variable\(s\) read by the code documented in \.env\.example/);
  assert.match(text(r), /warn 1 variable\(s\) are read and not documented SECRET_NAME/);
  assert.match(text(r), /1 documented variable\(s\) no code reads OLD_ONE/);
  assert.doesNotMatch(JSON.stringify(r), /ONLY_IN_THE_REAL_FILE|value-that-must-not-appear|PATH/);
  assert.match(text(envVars(repo({ 'a.js': 'process.env.TOKEN_URL;\n' }).dir)), /warn no example environment file TOKEN_URL/);
});

test('hotspots rank by changes and size, and name files that change together', () => {
  const body = (n: number): string => Array.from({ length: n }, (_, i) => `x${i}`).join('\n');
  const { dir, commit } = repo({ 'big.js': body(50), 'pair.js': body(5), 'quiet.js': body(500) });
  for (let i = 0; i < 5; i++) commit(`c${i}`, { 'big.js': body(51 + i), 'pair.js': body(6 + i) });
  const r = hotspots(dir);
  assert.equal(r.rows[1]?.label, 'big.js');
  assert.match(r.rows[1]?.detail ?? '', /6 changes, 55 lines/);
  assert.match(text(r), /change together big\.js and pair\.js: 6 commits, 100%/);
  assert.doesNotMatch(text(r), /quiet\.js|only one person|example\.invalid/);
});

test('size, the overview, and how long a marker has waited', () => {
  const long = Array.from({ length: 1200 }, (_, i) => `const v${i} = ${i};`).join('\n');
  const { dir, commit } = repo({ 'long.js': long, 'copy.js': long });
  commit('old marker', { 'old.js': `// TO${'DO'}: replace the shim\n` }, '2020-01-01T00:00:00Z');
  assert.match(text(sizes(dir)), /warn 2 source file\(s\) over 500 lines/);
  assert.match(text(sizes(dir)), /1 set\(s\) of identical files copy\.js = long\.js/);
  const all = insights(dir);
  assert.deepEqual(all.rows.map((x) => x.label.trim()), ['leftovers', 'suppressions', 'skipped', 'env', 'hotspots', 'size']);
  assert.equal(all.rows.find((x) => x.label.trim() === 'size')?.level, 'warn');
  assert.equal(all.rows.find((x) => x.label.trim() === 'env')?.level, 'pass');
  assert.throws(() => insights(dir, 'nope'), /Choose one of: leftovers/);
  const t = todos({ root: dir, o: null, session: 's', agent: 'a' });
  assert.match(text(t), /1 marker\(s\) are more than six months old old\.js:1 \d{4} days/);
});
