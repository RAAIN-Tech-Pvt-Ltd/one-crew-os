// Proves the public snapshot stands on its own before it is pushed: copies it somewhere outside this repository, so
// nothing private can be picked up by accident, then installs, typechecks and runs its tests. Exits non-zero on any
// failure.
//
//   node scripts/release/verify-public.mjs <folder holding the synced snapshot>
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const source = resolve(process.argv[2] ?? '');
if (!process.argv[2] || !existsSync(join(source, 'package.json'))) {
  console.error('usage: node scripts/release/verify-public.mjs <synced snapshot folder>');
  process.exit(2);
}
const work = mkdtempSync(join(tmpdir(), 'crew-public-'));
const copy = join(work, 'snapshot');
cpSync(source, copy, { recursive: true, filter: (p) => !['.git', 'node_modules'].includes(basename(p)) });
const env = { ...process.env, ONECREW_HOME: join(work, 'home') };
// One command line each, through the shell: npm is a .cmd file on Windows.
const run = (line) => { console.log(`$ ${line}`); execFileSync(line, { cwd: copy, env, stdio: 'inherit', shell: true }); };
try {
  // The public copy is a git checkout for whoever clones it, and some tests read it as one.
  run('git init -q');
  run('git add -A');
  run('npm ci');
  run('npm run typecheck');
  run('node --import=./test/settle.mjs --test --test-concurrency=6 --test-timeout=180000 "test/**/*.test.ts"');
  console.log('the public snapshot passes on its own.');
} catch {
  console.error('the public snapshot does not pass on its own; nothing should be published.');
  process.exitCode = 1;
} finally {
  try { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a temp folder left behind is harmless */ }
}
