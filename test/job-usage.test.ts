// Per-job counts, outcomes, runners, accounts and spend over a fixed set of runs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { UsageRecord } from '../src/core/ledger/record.ts';
import type { RunRecord } from '../src/core/schedule/run.ts';
import { jobAudit, jobUsage, renderJobAudit, renderJobUsage } from '../src/core/schedule/usage.ts';

const NOW = Date.UTC(2026, 11, 12);
const DAY = 86_400_000;
const run = (job: string, outcome: RunRecord['outcome'], ago: number, runner?: string): RunRecord => ({ job, startedAt: NOW - ago * DAY, ms: 1, outcome, exitCode: 0, tail: [], ...(runner ? { runner } : {}) });
let n = 0;
const used = (task: string, account: string, ago: number, o: Partial<UsageRecord> = {}): UsageRecord => ({ id: `u${++n}`, ts: NOW - ago * DAY, provider: 'claude', model: 'm', account, task, inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.5, costKind: 'estimated', source: 'run', ...o });

test('a report over a fixed set of runs counts runs, outcomes, runners, accounts and spend per job', () => {
  const rows = jobUsage(
    [run('lint', 'passed', 1), run('lint', 'failed', 2), run('lint', 'found', 3, 'server-1'), run('docs', 'waiting', 1), run('old', 'passed', 90)],
    [used('schedule:lint', 'one', 1), used('schedule:lint', 'two', 2, { costKind: 'reported', costUsd: 1.25 }), used('schedule:lint', 'one', 3, { costKind: 'unknown', costUsd: undefined }), used('schedule:docs', 'one', 1), used('manual-task', 'one', 1), used('schedule:old', 'one', 90)],
    NOW, 30);
  assert.deepEqual(rows.map((r) => r.job), ['docs', 'lint'], 'a job with no run in the window, and work that is not a job, are left out');
  const lint = rows.find((r) => r.job === 'lint')!;
  assert.deepEqual([lint.runs, lint.passed, lint.found, lint.failed], [3, 1, 1, 1]);
  assert.deepEqual(lint.runners, ['local', 'server-1']);
  assert.deepEqual(lint.accounts, ['one', 'two']);
  assert.equal(lint.tokens, 360);
  assert.deepEqual([lint.costReported, lint.costEstimated, lint.unpriced], [1.25, 0.5, 1], 'reported and estimated cost stay apart, and unpriced usage is counted');
  assert.equal(rows.find((r) => r.job === 'docs')!.waiting, 1);
});

test('the text says what each job ran and cost, and says so when nothing ran', () => {
  const text = renderJobUsage(jobUsage([run('lint', 'passed', 1)], [used('schedule:lint', 'one', 1)], NOW, 30), 30);
  assert.match(text, /lint\s+1 run\s+1 passed, 0 found, 0 failed, 0 timed out, 0 waiting\s+local\s+120 tokens on one\s+· reported \$0\.00, estimated \$0\.50/);
  assert.match(renderJobUsage([], 7), /No scheduled job ran or used an agent in the last 7 days\./);
});

test('schedule usage reads the job history and the ledger, as text and as JSON, and refuses a bad window', async () => {
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { scheduleCommand } = await import('../src/core/schedule/cli.ts');
  const { stateDir } = await import('../src/core/schedule/run.ts');
  const home = mkdtempSync(join(tmpdir(), 'job-usage-'));
  const root = join(home, 'repo');
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  try {
    mkdirSync(stateDir(root, home), { recursive: true });
    writeFileSync(join(stateDir(root, home), 'history.jsonl'), `${JSON.stringify(run('lint', 'passed', 1))}\n${JSON.stringify(run('lint', 'failed', 2))}\n`);
    const out: string[] = [];
    const io = { out: (t: string) => out.push(t), onecrew: [], home, now: () => NOW, usage: async () => [used('schedule:lint', 'one', 1)] };
    assert.equal(await scheduleCommand(['usage'], root, io), 0);
    assert.match(out.join('\n'), /lint\s+2 runs\s+1 passed, 0 found, 1 failed/);
    out.length = 0;
    assert.equal(await scheduleCommand(['usage'], root, { ...io, json: true }), 0);
    assert.equal((JSON.parse(out.join('')) as { jobs: { job: string; tokens: number }[] }).jobs[0]!.tokens, 120);
    out.length = 0;
    assert.equal(await scheduleCommand(['audit'], root, io), 0);
    assert.match(out.join('\n'), /lint\s+failed\s+on local[\s\S]*lint\s+passed\s+on local/);
    assert.match(out.join('\n'), /onecrew schedule approvals and onecrew risk log/);
    out.length = 0;
    assert.equal(await scheduleCommand(['audit', '--days', '0'], root, io), 2);
    out.length = 0;
    assert.equal(await scheduleCommand(['usage', '--days', 'x'], root, io), 2);
    assert.match(out.join('\n'), /--days takes a positive number/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('the audit lists each run with what it changed, where it went and its checks, and only what the run wrote', () => {
  const withSummary = (job: string, ago: number, summary: string[]): RunRecord => ({ ...run(job, 'found', ago), summary });
  const rows = jobAudit([
    withSummary('fix-lint', 1, ['Result: found', 'Files changed (2): a.ts, b.ts', 'Checks: passed', 'Change record: .changes/2026-12-11-fix-lint.md', 'Delivered: branch onecrew/fix-lint', 'Pull request (draft): https://example.test/pull/9', 'Needs a person: review it']),
    run('plain-check', 'passed', 2),
    run('old', 'passed', 90),
  ], NOW, 30);
  assert.deepEqual(rows.map((r) => r.job), ['plain-check', 'fix-lint'], 'oldest first, and a run outside the window is left out');
  const lint = rows[1]!;
  assert.deepEqual(lint.files, ['a.ts', 'b.ts']);
  assert.equal(lint.pullRequest, 'https://example.test/pull/9');
  assert.equal(lint.record, '.changes/2026-12-11-fix-lint.md');
  assert.equal(lint.checks, 'passed');
  assert.deepEqual(rows[0]!.files, [], 'a plain check changed nothing and claims nothing');
  const text = renderJobAudit(rows, 30);
  assert.match(text, /changed 2 file\(s\): a\.ts, b\.ts/);
  assert.match(text, /draft pull request: https:\/\/example\.test\/pull\/9/);
  assert.match(text, /onecrew schedule approvals and onecrew risk log/);
  assert.match(renderJobAudit([], 7), /No scheduled job ran in the last 7 days\./);
});
