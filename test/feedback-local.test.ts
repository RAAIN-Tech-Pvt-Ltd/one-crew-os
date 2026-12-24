// "Does this work for you?" on this computer: saved locally with the environment, never sent, flagged not moved.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { localFeedback, localReports, osName, type LocalContext } from '../src/core/feedback-local.ts';

const env = { os: 'Windows 11', arch: 'x64', version: '0.1.0', channel: 'git', terminal: 'Windows Terminal' };

function context(issues = '[]'): LocalContext & { done: () => void } {
  const home = mkdtempSync(join(tmpdir(), 'oc-feedback-'));
  let at = 10;
  return { home, form: 'https://example.test/issues/new', env: () => env, now: () => at++, read: () => issues, done: () => rmSync(home, { recursive: true, force: true }) };
}

test('a report is saved with its environment and prints the public form, filled in', () => {
  const ctx = context();
  try {
    const out = localFeedback(['report', 'start a project', 'broken', '--message', 'it hangs'], ctx)!;
    assert.equal(out.code, 0);
    assert.match(out.lines[0]!, /Nothing was sent/);
    const url = new URL(out.lines.at(-1)!);
    assert.equal(url.searchParams.get('capability'), 'start a project');
    assert.equal(url.searchParams.get('result'), 'Does not work');
    assert.equal(url.searchParams.get('os'), 'Windows 11');
    assert.deepEqual(localReports(ctx.home).map((r) => [r.verdict, r.message, r.env.arch]), [['broken', 'it hangs', 'x64']]);
  } finally { ctx.done(); }
});

test('a report carrying a secret or an email is not saved; a bad answer is refused', () => {
  const ctx = context();
  try {
    assert.equal(localFeedback(['report', 'start', 'works', '--message', 'mail me at a@example.com'], ctx)!.code, 1);
    assert.equal(localFeedback(['report', 'start', 'maybe'], ctx)!.code, 2);
    assert.deepEqual(localReports(ctx.home), []);
  } finally { ctx.done(); }
});

test('status counts this computer beside public reports and only flags a demotion', () => {
  const body = '### Capability\n\nstart\n\n### Result\n\nDoes not work\n\n### Operating system\n\nWindows 11\n\n### Consent\n\n- [x] yes';
  const ctx = context(JSON.stringify([{ number: 1, user: { login: 'ann' }, created_at: '2026-12-01T00:00:00Z', body, labels: ['capability-feedback'] }]));
  try {
    localFeedback(['report', 'start', 'broken'], ctx);
    const out = localFeedback(['status', 'issues.json'], ctx)!;
    assert.match(out.lines[0]!, /start on Windows 11: reported broken by 2 users.*a person decides/);
  } finally { ctx.done(); }
});

test('a damaged store is reported and never overwritten', () => {
  const ctx = context();
  try {
    writeFileSync(join(ctx.home, 'capability-feedback.json'), '{"oops":1}');
    const out = localFeedback(['report', 'start', 'works'], ctx)!;
    assert.equal(out.code, 1);
    assert.match(out.lines[0]!, /not a list of reports/);
  } finally { ctx.done(); }
});

test('operating system names match the public form', () => {
  assert.equal(osName('win32', '10.0.26300'), 'Windows 11');
  assert.equal(osName('win32', '10.0.19045'), 'Windows 10');
  assert.equal(osName('darwin', '24.1.0'), 'macOS 15');
  assert.equal(osName('linux', '6.8.0', 'ID=ubuntu\nID_LIKE=debian\n'), 'Linux (Debian or Ubuntu)');
  assert.equal(osName('linux', '6.8.0', 'ID=arch\n'), 'Linux (other)');
});
