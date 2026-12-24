// Verification states are honest: a skip is never a pass, a failure outweighs everything, a blocker is named, and a result goes stale.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { CheckResult, RunReport, Tier } from '../src/core/standards/checks.ts';
import { categoryOf, entryFrom, history, record, renderStatus, stateOf, statusOf, treeKey, verificationCommand, type VerifyDeps } from '../src/core/verification.ts';

const r = (id: string, status: CheckResult['status'], ...details: string[]): CheckResult => ({ id, status, details, ms: 5 });
const report = (results: CheckResult[], tier: Tier = 'fast'): RunReport => ({ tier, results, ok: results.every((x) => x.status !== 'fail'), files: 3 });
const stateFor = (...results: CheckResult[]) => entryFrom(report(results), { treeKey: 'k' }).state;
const tmp = (): string => mkdtempSync(join(tmpdir(), 'crew-verify-'));

test('every check passed: VERIFIED', () => assert.equal(stateFor(r('step:types', 'pass'), r('step:tests', 'pass')), 'VERIFIED'));
test('a skipped check is never a pass: PARTIALLY VERIFIED, with the reason', () => {
  const e = entryFrom(report([r('step:types', 'pass'), r('docs.adr', 'skip', 'no ADR changed')]), { treeKey: 'k' });
  assert.equal(e.state, 'PARTIALLY VERIFIED');
  assert.deepEqual(e.counts, { pass: 1, fail: 0, skip: 1, blocked: 0, total: 2 });
  assert.equal(e.checks[1]!.reason, 'no ADR changed');
});
test('nothing passed: UNVERIFIED, whether nothing ran or everything skipped', () => {
  assert.equal(stateFor(), 'UNVERIFIED');
  assert.equal(stateFor(r('a', 'skip', 'no files changed')), 'UNVERIFIED');
});
test('any failure: FAILED, even when everything else passed or was blocked', () => {
  assert.equal(stateFor(r('step:tests', 'fail', 'ℹ fail 2'), r('step:types', 'pass')), 'FAILED');
  assert.equal(stateFor(r('step:tests', 'fail', 'x'), r('step:build', 'skip', 'docker is not installed')), 'FAILED');
});
test('a check that could not run for a stated reason is BLOCKED, and the reason is shown', () => {
  const e = entryFrom(report([r('step:types', 'pass'), r('step:e2e', 'skip', 'playwright is not installed')]), { treeKey: 'k' });
  assert.equal(e.state, 'BLOCKED');
  assert.equal(e.checks[1]!.status, 'blocked');
  assert.match(renderStatus(statusOf([e], 'k')).join('\n'), /blocked\s+other\s+step:e2e: playwright is not installed/);
  assert.equal(stateFor(r('step:e2e', 'skip', 'chromium not found')), 'BLOCKED', 'blocked also when nothing passed');
});
test('checks are grouped into the categories a person asks about', () => {
  const cats = ['step:types', 'step:lint', 'step:format', 'step:build', 'step:tests', 'secrets.scan', 'docs.links', 'rules.hygiene'].map(categoryOf);
  assert.deepEqual(cats, ['type check', 'lint', 'format', 'build', 'tests', 'security', 'docs', 'other']);
});
test('failed output is kept, bounded, and never carries a credential', () => {
  const key = 'sk-' + 'm3n4b5v6c7x8z9a1s2d3f4';
  const e = entryFrom(report([r('step:tests', 'fail', 'one', 'two', `Authorization: ${key}`, 'end')]), { treeKey: 'k' });
  assert.equal(e.failedOutput.length, 1);
  assert.match(e.failedOutput[0]!, /^step:tests: one\ntwo\n.*\[redacted\]\nend$/s);
  assert.ok(!JSON.stringify(e).includes(key));
});
test('a passing run never claims every feature works', () => {
  const text = renderStatus(statusOf([entryFrom(report([r('step:tests', 'pass')]), { treeKey: 'k' })], 'k')).join('\n');
  assert.match(text, /^VERIFIED/);
  assert.match(text, /does not show that every feature works/);
  assert.match(text, /passed: tests/);
});

function gitRepo(): string {
  const dir = tmp();
  const git = (...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return dir;
}

test('the tree key changes with any edit, including a new file, and is the same when nothing changed', () => {
  const dir = gitRepo();
  const k0 = treeKey(dir);
  assert.equal(treeKey(dir), k0);
  writeFileSync(join(dir, 'a.txt'), 'two\n');
  const k1 = treeKey(dir);
  assert.notEqual(k1, k0);
  writeFileSync(join(dir, 'new.txt'), 'x\n');
  const k2 = treeKey(dir);
  assert.notEqual(k2, k1);
  writeFileSync(join(dir, 'new.txt'), 'y\n');
  assert.notEqual(treeKey(dir), k2, 'an untracked file’s content counts');
});

test('a result goes out of date when the files change after it, and the history keeps every run', async () => {
  const dir = gitRepo();
  const file = join(tmp(), 'v.jsonl');
  let results: CheckResult[] = [r('step:tests', 'fail', 'ℹ fail 1')];
  const out: string[] = [];
  const deps: VerifyDeps = { run: async () => report(results), key: () => treeKey(dir), now: () => Date.UTC(2026, 11, 4, 10) };
  assert.equal(await verificationCommand(['record', '--session', 'S1'], file, deps, (t) => out.push(t)), 1, 'a failed run exits non-zero');
  writeFileSync(join(dir, 'a.txt'), 'fixed\n');
  results = [r('step:tests', 'pass'), r('docs.adr', 'skip', 'no ADR changed')];
  assert.equal(await verificationCommand(['record', '--session', 'S1'], file, deps, (t) => out.push(t)), 0);
  assert.equal(history(file).length, 2, 'the earlier failure is preserved');
  out.length = 0;
  await verificationCommand(['show', '--session', 'S1'], file, deps, (t) => out.push(t));
  assert.match(out.join('\n'), /^PARTIALLY VERIFIED\n/);
  assert.match(out.join('\n'), /earlier: FAILED \(2026-12-04 10:00\)/);
  assert.doesNotMatch(out.join('\n'), /out of date/);
  writeFileSync(join(dir, 'a.txt'), 'edited after the run\n');
  out.length = 0;
  await verificationCommand(['show', '--session', 'S1'], file, deps, (t) => out.push(t));
  assert.match(out.join('\n'), /PARTIALLY VERIFIED \(out of date: the files changed after this run; run it again\)/);
  out.length = 0;
  await verificationCommand(['history'], file, deps, (t) => out.push(t));
  assert.match(out.join('\n'), /FAILED\s+fast\s+0 passed, 1 failed[\s\S]*PARTIALLY VERIFIED\s+fast\s+1 passed, 0 failed, 1 skipped, 0 blocked\s+\[S1\]/);
});

test('no recorded run is UNVERIFIED, and a bad tier or verb is refused', async () => {
  const deps: VerifyDeps = { run: async () => report([]), key: () => 'k' };
  const out: string[] = [];
  const file = join(tmp(), 'none.jsonl');
  assert.equal(await verificationCommand([], file, deps, (t) => out.push(t)), 0);
  assert.match(out.join('\n'), /^UNVERIFIED: no checks have been recorded/);
  assert.equal(await verificationCommand(['record', '--tier', 'nope'], file, deps, () => undefined), 2);
  assert.equal(await verificationCommand(['bogus'], file, deps, () => undefined), 2);
  assert.equal(stateOf([]), 'UNVERIFIED');
  record(file, entryFrom(report([r('a', 'pass')]), { treeKey: 'k' }));
  assert.equal(history(file).length, 1);
});
