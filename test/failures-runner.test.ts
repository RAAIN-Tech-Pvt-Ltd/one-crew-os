// The runner stops a check that cannot be fixed by trying again, and says why; it does not loop.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runAgentOps } from '../src/core/agentops/cli.ts';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { runTask } from '../src/core/agentops/runner.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { readSignals } from '../src/core/reliability.ts';
import { LedgerStore } from '../src/core/ledger/store.ts';

const NOW = Date.UTC(2026, 11, 4);
const ok = JSON.stringify({ type: 'result', is_error: false, result: 'ok', session_id: 's' });

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'crew-fail-'));
  const store = new AgentOpsStore(join(dir, 'ops'));
  const io = { out: () => undefined, err: () => undefined, store, now: () => NOW, machine: 'box', has: async (c: string) => c === 'claude' };
  await runAgentOps(['account', 'add', 'a', '--provider', 'claude', '--login', join(dir, 'login')], false, io);
  let spawns = 0;
  const spawner: Spawner = async () => { spawns++; return { code: 0, stdout: ok, stderr: '' }; };
  return { dir, store, ledger: new LedgerStore(store.ledgerRoot(), 'box'), spawner, spawns: () => spawns };
}

test('a check that fails for a missing tool stops after one attempt, with the report and the recovery', async () => {
  const t = await setup();
  let gates = 0;
  const outcome = await runTask({ store: t.store, ledger: t.ledger, spawner: t.spawner, now: () => NOW, gate: async () => { gates++; return { code: 127, output: 'sh: eslint: command not found' }; } }, { prompt: 'p', cwd: t.dir, verify: 'npm run lint' });
  assert.equal(outcome.status, 'failed');
  assert.equal(gates, 1);
  assert.equal(t.spawns(), 1, 'the agent was not asked to retry something it cannot fix');
  if (outcome.status !== 'failed') return;
  assert.match(outcome.reason, /a person is needed \(environment: A program or file the step needs is missing\)/);
  assert.equal(outcome.report?.category, 'environment');
  assert.ok(outcome.decisions.some((d) => /recovery: Install or restore/.test(d)));
});

test('a check that keeps failing the same way on the same model stops with an explanation', async () => {
  const t = await setup();
  // a phase setting pins one model, so every attempt is the same approach
  assert.equal(await runAgentOps(['usage', 'phase-budget', 'implement', '--retries', '5'], false, { out: () => undefined, err: () => undefined, store: t.store, now: () => NOW, machine: 'box', has: async () => true }), 0);
  let gates = 0;
  const outcome = await runTask({ store: t.store, ledger: t.ledger, spawner: t.spawner, now: () => NOW, gate: async () => { gates++; return { code: 1, output: 'FAIL: 2 tests' }; } }, { prompt: 'p', cwd: t.dir, verify: 'npm test', model: 'sonnet' });
  assert.equal(outcome.status, 'failed');
  assert.equal(gates, 2, 'stopped at the second identical failure, not at the cap of 5 retries');
  assert.match(outcome.status === 'failed' ? outcome.reason : '', /the same error happened twice in a row/);
});

test('every finished run writes one reliability signal: a verified success, a failed check by category, and only counts', async () => {
  const t = await setup();
  const good = await runTask({ store: t.store, ledger: t.ledger, spawner: t.spawner, now: () => NOW, gate: async () => ({ code: 0, output: 'ok' }) }, { prompt: 'p', cwd: t.dir, verify: 'npm test', itemId: 'W-1' });
  assert.equal(good.status, 'done');
  const bad = await runTask({ store: t.store, ledger: t.ledger, spawner: t.spawner, now: () => NOW, gate: async () => ({ code: 127, output: 'sh: eslint: command not found' }) }, { prompt: 'p', cwd: t.dir, verify: 'npm run lint' });
  assert.equal(bad.status, 'failed');
  const signals = readSignals(join(t.store.home, 'reliability.jsonl'));
  assert.equal(signals.length, 2, 'one signal per finished run, nothing for a run that never started');
  assert.deepEqual([signals[0]!.run, signals[0]!.success, signals[0]!.verified, signals[0]!.retries], ['W-1', true, true, 0]);
  assert.deepEqual([signals[1]!.success, signals[1]!.verified, signals[1]!.retries], [false, false, 0], 'the first failed check is the check, not a retry');
  assert.equal(signals[1]!.failures[0]!.category, 'environment');
  assert.ok(!JSON.stringify(signals).includes('command not found'), 'no output text reaches a signal');
});

test('a destructive check is never auto-retried: an irreversible command that fails stops for a person, even approved once', async () => {
  const t = await setup();
  let gates = 0;
  const outcome = await runTask({ store: t.store, ledger: t.ledger, spawner: t.spawner, now: () => NOW, gate: async () => { gates++; return { code: 1, output: 'rm: cannot remove' }; } }, { prompt: 'p', cwd: t.dir, verify: 'rm -rf build && npm test', approveRisk: true });
  assert.equal(outcome.status, 'failed');
  assert.equal(gates, 1, 'the destructive step was not run again on its own');
  if (outcome.status !== 'failed') return;
  assert.match(outcome.reason, /destructive and has not been assessed/);
  assert.ok(outcome.report?.destructive);
  assert.ok(outcome.decisions.some((x) => /destructive, so it is not retried/.test(x)), 'the report says what to do instead');
});

test('a high-risk check command is refused without approval, nothing runs, and the refusal is recorded; with approval it runs and is recorded', async () => {
  const t = await setup();
  const entries: import('../src/core/risk.ts').ApprovalEntry[] = [];
  let gates = 0;
  const deps = { store: t.store, ledger: t.ledger, spawner: t.spawner, now: () => NOW, gate: async () => { gates++; return { code: 0, output: 'ok' }; }, recordApproval: (e: import('../src/core/risk.ts').ApprovalEntry) => entries.push(e) };
  const refused = await runTask(deps, { prompt: 'p', cwd: t.dir, verify: 'rm -rf build && npm test' });
  assert.equal(refused.status, 'failed');
  assert.equal(t.spawns(), 0, 'the agent was never started');
  assert.equal(gates, 0);
  assert.match(refused.status === 'failed' ? refused.reason : '', /is high risk \(deletes files or folders recursively or by force\), so nothing ran\. Read it with onecrew risk, then pass --approve-risk/);
  assert.deepEqual(entries.map((e) => [e.tier, e.answer, e.allowed, e.actor]), [['high', 'no-one-to-ask', false, 'runner']]);

  const approved = await runTask(deps, { prompt: 'p', cwd: t.dir, verify: 'rm -rf build && npm test', approveRisk: true });
  assert.equal(approved.status, 'done');
  assert.equal(gates, 1);
  assert.deepEqual(entries.map((e) => e.answer), ['no-one-to-ask', 'approve']);

  // an ordinary check is not asked about
  const before = entries.length;
  assert.equal((await runTask(deps, { prompt: 'p', cwd: t.dir, verify: 'npm test' })).status, 'done');
  assert.equal(entries.length, before);
});
