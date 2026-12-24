import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// The lock is machine wide, so the test gets its own data home and is not inside another step's lock.
process.env.ONECREW_HOME = mkdtempSync(join(tmpdir(), 'crew-lock-home-'));
delete process.env.ONECREW_STEP_LOCK_HELD;
const { runChecks } = await import('../src/core/standards/checks.ts');
const { defaultOptions } = await import('../src/core/standards/options.ts');
const { dataHome } = await import('../src/core/paths.ts');
const { allowChecks } = await import('../src/core/trust.ts');

const repo = (command: string) => {
  const root = mkdtempSync(join(tmpdir(), 'crew-lock-repo-'));
  const o = defaultOptions('demo');
  o.steps.fast = [{ id: 's', command }];
  allowChecks(root, o);
  return { root, o };
};
const only = { tier: 'fast' as const, only: ['step:s'], files: [] as string[] };

test('two steps asked for at once run one after the other', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'crew-lock-log-')), 'order.txt');
  const script = (n: string) => `node -e "const f=require('fs');f.appendFileSync(process.argv[1],'${n}+ ');setTimeout(()=>{f.appendFileSync(process.argv[1],'${n}- ')},700)" "${log}"`;
  const a = repo(script('a')); const b = repo(script('b'));
  const [ra, rb] = await Promise.all([runChecks(a.root, a.o, only), runChecks(b.root, b.o, only)]);
  assert.ok(ra.ok && rb.ok);
  const order = (await import('node:fs')).readFileSync(log, 'utf8').trim();
  assert.match(order, /^(a\+ a- b\+ b-|b\+ b- a\+ a-)$/, `overlapped: ${order}`);
  assert.equal(existsSync(join(dataHome(), 'step.lock')), false, 'the lock is released');
});

test('a lock left by a dead process is taken over, and a replaced run ends its step', async () => {
  const lock = join(dataHome(), 'step.lock');
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'pid'), '2147483646');
  const quick = repo('node -e "0"');
  assert.ok((await runChecks(quick.root, quick.o, only)).ok, 'a dead holder does not block');
  const slow = repo('node -e "setTimeout(()=>0,60000)"');
  const t = Date.now();
  const r = await runChecks(slow.root, slow.o, { ...only, superseded: () => Date.now() - t > 1500 });
  assert.equal(r.ok, false);
  assert.ok(Date.now() - t < 20_000, 'the step was ended, not waited for');
});
