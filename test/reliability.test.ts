import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { QUIET_AFTER, byWeek, evalCases, metrics, readSignals, record, reliabilityCommand, signal } from '../src/core/reliability.ts';

const T = Date.UTC(2026, 11, 1);
const sig = (run: string, o: Partial<Parameters<typeof signal>[0]> = {}) => signal({ run, success: true, ...o }, T);

test('no data is reported as no data, never as 0% or 100%', () => {
  const m = metrics([]);
  assert.equal(m.completionRate, null);
  assert.equal(m.costPerSuccess, null);
  const unchecked = metrics([sig('a')]);
  assert.equal(unchecked.testPassRate, null, 'a run with no checks is not a pass');
});

test('rates are computed from counts', () => {
  const m = metrics([
    sig('a', { verified: true, toolCalls: 10, toolFailures: 1, costUsd: 2 }),
    sig('b', { success: false, verified: false, toolCalls: 10, toolFailures: 4, retries: 2, repeatedFailures: 1, corrections: 1, costUsd: 3, regression: true }),
  ]);
  assert.equal(m.completionRate, 0.5);
  assert.equal(m.testPassRate, 0.5);
  assert.equal(m.regressionRate, 0.5);
  assert.equal(m.toolReliability, 15 / 20);
  assert.equal(m.retriesPerRun, 1);
  assert.equal(m.repeatedFailureRate, 0.5);
  assert.equal(m.interventionsPerRun, 0.5);
  assert.equal(m.costPerSuccess, 5, 'all spend counts, divided by the runs that succeeded');
});

test('impossible numbers are refused, not clamped', () => {
  assert.throws(() => sig('a', { toolCalls: 1, toolFailures: 2 }), /toolFailures/);
  assert.throws(() => sig('a', { retries: -1 }), /whole number/);
  assert.throws(() => sig('a', { retries: 1, repeatedFailures: 2 }), /repeatedFailures/);
  assert.throws(() => sig('a b'), /id without spaces/);
  assert.throws(() => sig('a', { incomplete: true }), /both successful and incomplete/);
});

test('a failure is kept as category and fingerprint, with credentials removed', () => {
  const key = 'sk-' + 'abcdefghijklmnop1234';
  const s = sig('a', { success: false, failures: [{ category: 'shell', fingerprint: `bad key ${key}` }] });
  assert.ok(!JSON.stringify(s).includes(key));
  assert.ok(!('output' in s) && !('prompt' in s));
});

test('a failure seen in two different runs becomes an evaluation case; one run repeating it does not', () => {
  const f = { category: 'tests', fingerprint: 'tests:2 failing' };
  const cases = evalCases([sig('r1', { success: false, failures: [f, f] }), sig('r2', { success: false, failures: [f] }), sig('r3', { success: false, failures: [{ category: 'network', fingerprint: 'dns' }] })]);
  assert.equal(cases.length, 1);
  assert.deepEqual(cases[0]?.runs, ['r1', 'r2']);
  assert.equal(cases[0]?.occurrences, 3);
  assert.equal(evalCases([sig('r1', { success: false, failures: [f, f] })]).length, 0);
});

test('a case stays open until enough runs in a row succeed after it was last seen, and opens again when it recurs', () => {
  const f = { category: 'tests', fingerprint: 'tests:2 failing' };
  const hit = (run: string) => sig(run, { success: false, failures: [f] });
  const ok = (run: string) => sig(run);
  const base = [hit('r1'), hit('r2')];
  assert.equal(evalCases(base)[0]!.state, 'open');
  const clean = Array.from({ length: QUIET_AFTER }, (_, i) => ok(`c${i}`));
  const quiet = evalCases([...base, ok('x'), sig('y', { success: false }), ...clean])[0]!;
  assert.equal(quiet.state, 'quiet', 'only the successes after the last failure of any kind count toward the streak');
  assert.deepEqual([quiet.runsSince, quiet.cleanSince], [QUIET_AFTER + 2, QUIET_AFTER + 1]);
  assert.equal(evalCases([...base, ok('x'), sig('y', { success: false }), ...clean.slice(1)])[0]!.state, 'open');
  assert.equal(evalCases([...base, ...clean, hit('r3')])[0]!.state, 'open', 'one more occurrence opens it again');
});

test('the trend is per week, oldest first', () => {
  const w = byWeek([signal({ run: 'b', success: false }, Date.UTC(2026, 11, 20)), signal({ run: 'a', success: true }, Date.UTC(2026, 11, 1))]);
  assert.equal(w.length, 2);
  assert.ok(w[0]!.week < w[1]!.week);
  assert.equal(w[0]!.metrics.completionRate, 1);
});

test('the command records, shows and lists cases from a file on this computer', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'crew-rel-')), 'reliability.jsonl');
  const out: string[] = [];
  const run = (...a: string[]) => reliabilityCommand(a, file, (t) => out.push(t), T);
  assert.equal(run('record', 'r1', '--failed', '--failure', 'tests:2 failing'), 0);
  assert.equal(run('record', 'r2', '--failed', '--failure', 'tests:2 failing', '--retries', '1', '--repeated', '1'), 0);
  assert.equal(run('record', 'r3', '--success', '--verified', '--tool-calls', '4'), 0);
  assert.equal(readSignals(file).length, 3);
  out.length = 0;
  run('show');
  assert.match(out.join('\n'), /3 run\(s\)[\s\S]*completed: +33%/);
  out.length = 0;
  run('cases');
  assert.match(out.join('\n'), /case-001 +open +tests +2 run\(s\).*\(last seen 2026-12-01; 1 of 1 run\(s\) since succeeded\)/);
  assert.equal(run('record', 'r4'), 2, 'success or failed must be said');
  assert.equal(run('record', 'r5', '--success', '--retries', 'x'), 1);
  record(file, sig('r6'));
  assert.ok(readFileSync(file, 'utf8').endsWith('\n'));
});
