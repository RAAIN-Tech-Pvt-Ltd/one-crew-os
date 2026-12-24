// A failure says what it was, and a run cannot loop: retries are bounded, destructive steps wait, repeats stop.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decideRetry, describeFailure, redact, renderFailure, type Category } from '../src/core/agentops/failures.ts';

const cases: [string, Parameters<typeof describeFailure>[0], Category][] = [
  ['model overload', { text: 'API Error: 529 overloaded' }, 'model'],
  ['usage limit', { text: 'Claude usage limit reached' }, 'model'],
  ['signed out', { text: 'Not logged in · Please run /login' }, 'model'],
  ['network', { text: 'fetch failed: ECONNRESET' }, 'network'],
  ['memory', { text: 'FATAL ERROR: heap out of memory' }, 'resource'],
  ['disk', { text: 'write failed: ENOSPC: no space left on device' }, 'resource'],
  ['permission', { text: "EACCES: permission denied, open '/etc/x'" }, 'permission'],
  ['missing tool', { text: 'bash: flutter: command not found', command: 'flutter run' }, 'environment'],
  ['tests', { text: 'ℹ tests 9\nℹ fail 2' }, 'test-failure'],
  ['validation', { text: 'Error: invalid option --colour' }, 'validation'],
  ['timeout', { text: 'no output', timedOut: true }, 'timeout'],
  ['unknown command', { text: 'it broke', exitCode: 1, command: 'make all' }, 'shell'],
  ['unknown tool', { text: 'it broke' }, 'tool'],
];
for (const [name, input, category] of cases) {
  test(`a ${name} failure is classed ${category}`, () => assert.equal(describeFailure(input).category, category));
}

test('every failure answers what, where, why, which command, the output, retry safety, recovery and whether a person is needed', () => {
  const r = describeFailure({ text: 'line one\nTypeError: x is not a function', exitCode: 1, command: 'node build.js', where: 'phase: build' });
  assert.deepEqual(Object.keys(r).sort(), ['category', 'command', 'destructive', 'fingerprint', 'needsPerson', 'output', 'recovery', 'retrySafe', 'what', 'where', 'why'].sort());
  assert.equal(r.where, 'phase: build');
  assert.equal(r.why, 'TypeError: x is not a function');
  assert.match(renderFailure(r).join('\n'), /where:\s+phase: build \(node build\.js\)[\s\S]*retry:\s+not safe; a person is needed/);
  assert.equal(describeFailure({ text: '' , command: 'x', exitCode: 3 }).why, undefined, 'a cause is never invented');
  assert.match(renderFailure(describeFailure({ text: '', command: 'x', exitCode: 3 })).join('\n'), /not stated in the output/);
});

test('credentials never reach the report', () => {
  const key = 'sk-' + 'a1b2c3d4e5f6g7h8i9j0k1';
  const r = describeFailure({ text: `request failed\nAuthorization: ${key}\nboom`, command: 'curl' });
  assert.ok(!r.output.includes(key) && r.output.includes('[redacted]'));
  assert.equal(redact(`token=${'z'.repeat(12)}`), '[redacted]');
});

test('the output kept is the end of it, and bounded', () => {
  const r = describeFailure({ text: `${'a\n'.repeat(5000)}the end`, command: 'x' });
  assert.ok(r.output.length <= 2000 && r.output.endsWith('the end'));
});

test('retries are bounded, never infinite', () => {
  const fail = (n: number) => describeFailure({ text: `ECONNRESET on attempt ${'x'.repeat(n)}`, command: 'fetch' });
  const history = [];
  const verdicts: boolean[] = [];
  for (let i = 1; i <= 8; i++) { history.push(fail(i)); const d = decideRetry(history, { maxRetries: 3 }); verdicts.push(d.retry); if (!d.retry) break; }
  assert.deepEqual(verdicts, [true, true, true, false], 'three retries are allowed, the fourth failure stops');
  assert.match(decideRetry(history, { maxRetries: 3 }).reason, /limit is 3 retries/);
});

test('the same error twice in a row stops the run with an explanation', () => {
  const a = describeFailure({ text: 'FAIL src/a.test.ts\n2 failed', command: 'npm test' });
  const b = describeFailure({ text: 'FAIL src/a.test.ts\n2 failed', command: 'npm test' });
  assert.equal(decideRetry([a], {}).retry, true);
  const d = decideRetry([a, b], {});
  assert.ok(!d.retry && /same error happened twice/.test(d.reason));
  const changed = describeFailure({ text: 'FAIL src/b.test.ts\n1 failed', command: 'npm test' });
  assert.equal(decideRetry([a, changed], {}).retry, true, 'a different error is progress');
});

test('a destructive step is never retried without a safety assessment', () => {
  const r = describeFailure({ text: 'ECONNRESET during upload', command: 'rm -rf build && deploy', destructive: true });
  assert.equal(r.retrySafe, false);
  assert.match(r.recovery, /destructive/);
  const d = decideRetry([r], {});
  assert.ok(!d.retry && /destructive and has not been assessed/.test(d.reason));
  assert.equal(decideRetry([r], { safetyAssessed: true }).retry, false, 'the report itself still says a person is needed');
  const same = describeFailure({ text: 'ECONNRESET during upload', command: 'upload' });
  assert.equal(decideRetry([same], {}).retry, true, 'the same failure on a safe step is retried');
});

test('failures that need a person, or are not safe to repeat, stop at once', () => {
  for (const text of ['EACCES: permission denied', 'bash: foo: command not found', 'heap out of memory', 'Not logged in']) {
    const d = decideRetry([describeFailure({ text, command: 'x' })], {});
    assert.ok(!d.retry && /stopped: a person is needed/.test(d.reason), text);
  }
  assert.equal(decideRetry([], {}).retry, false);
});

test('a failing quality check with no known cause is a failed check the agent can fix; a missing tool in it still needs a person', () => {
  const plain = describeFailure({ text: 'boom', exitCode: 1, command: 'npm test', check: true });
  assert.ok(plain.category === 'test-failure' && plain.retrySafe && !plain.needsPerson);
  const missing = describeFailure({ text: 'sh: eslint: command not found', exitCode: 127, command: 'npm run lint', check: true });
  assert.equal(missing.category, 'environment');
});

test('the same error after a different model or account is a new attempt, not a repeat', () => {
  const a = describeFailure({ text: 'FAIL: 2 tests', command: 'npm test', check: true, attempt: 'acct/sonnet' });
  const b = describeFailure({ text: 'FAIL: 2 tests', command: 'npm test', check: true, attempt: 'acct/opus' });
  const c = describeFailure({ text: 'FAIL: 2 tests', command: 'npm test', check: true, attempt: 'acct/opus' });
  assert.equal(decideRetry([a, b], {}).retry, true);
  assert.equal(decideRetry([a, b, c], {}).retry, false);
});
