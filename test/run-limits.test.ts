// A run warns as a limit is approached and stops instead of silently exceeding it: spend, time, day and task.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runAgentOps } from '../src/core/agentops/cli.ts';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { budgetStatus, runTask } from '../src/core/agentops/runner.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { LedgerStore } from '../src/core/ledger/store.ts';

const T0 = Date.UTC(2026, 11, 4, 12);

/** A gate whose output differs every time, so a repeat of the same error is not what stops the run. */
const failing = () => { let n = 0; return async () => ({ code: 1, output: `FAIL: ${++n} test(s)` }); };

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'crew-limits-'));
  const store = new AgentOpsStore(join(dir, 'ops'));
  const out: string[] = [];
  let clock = T0;
  const io = { out: (t: string) => out.push(t), err: (t: string) => out.push(t), store, now: () => clock, machine: 'box', has: async (c: string) => c === 'claude' };
  await runAgentOps(['account', 'add', 'a', '--provider', 'claude', '--login', join(dir, 'login')], false, io);
  const ledger = new LedgerStore(store.ledgerRoot(), 'box');
  let spawns = 0;
  const costly = (usd: number, minutes: number): Spawner => async () => { spawns++; clock += minutes * 60000; return { code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: 'ok', session_id: 's', total_cost_usd: usd, usage: { input_tokens: 400, output_tokens: 100 } }), stderr: '' }; };
  return { dir, store, ledger, io, out, costly, spawns: () => spawns, now: () => clock };
}

test('a run budget warns at 80% and stops before another attempt when it is spent', async () => {
  const t = await setup();
  assert.equal(await runAgentOps(['usage', 'budget', '--run', '1'], false, t.io), 0);
  const deps = { store: t.store, ledger: t.ledger, spawner: t.costly(0.85, 0), now: t.now, gate: failing() };
  const outcome = await runTask(deps, { prompt: 'p', cwd: t.dir, verify: 'npm test', model: 'sonnet' });
  assert.equal(outcome.status, 'failed');
  assert.equal(t.spawns(), 2, 'a third attempt did not start');
  assert.ok(outcome.decisions.some((d) => /warning: 85% of the run budget of \$1 is used \(\$0\.85\)/.test(d)), outcome.decisions.join('\n'));
  assert.match(outcome.status === 'failed' ? outcome.reason : '', /the run budget of \$1 is spent \(\$1\.70\); change it with onecrew usage budget/);
});

test('a run time limit stops the run between attempts', async () => {
  const t = await setup();
  await runAgentOps(['usage', 'budget', '--run-minutes', '3.5'], false, t.io);
  const deps = { store: t.store, ledger: t.ledger, spawner: t.costly(0.01, 3), now: t.now, gate: failing() };
  const outcome = await runTask(deps, { prompt: 'p', cwd: t.dir, verify: 'npm test', model: 'sonnet' });
  assert.equal(outcome.status, 'failed');
  assert.equal(t.spawns(), 2);
  assert.ok(outcome.decisions.some((d) => /warning: 85% of the run time limit of 3\.5 min/.test(d)));
  assert.match(outcome.status === 'failed' ? outcome.reason : '', /the run time limit of 3\.5 min is spent \(6\.0 min\)/);
});

test('no limit set means no warning and no stop', async () => {
  const t = await setup();
  const deps = { store: t.store, ledger: t.ledger, spawner: t.costly(5, 60), now: t.now, gate: async () => ({ code: 0, output: 'ok' }) };
  const outcome = await runTask(deps, { prompt: 'p', cwd: t.dir, verify: 'npm test', model: 'sonnet' });
  assert.equal(outcome.status, 'done');
  assert.ok(!outcome.decisions.some((d) => /warning/.test(d)));
});

test('the day and task budgets warn as they are approached, and a custom warning point is used', async () => {
  const t = await setup();
  await t.ledger.append([{ id: 'x', ts: T0, provider: 'claude', model: 'sonnet', account: 'a', task: 'T-1', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 8.5, costKind: 'estimated', source: 'run' }]);
  await runAgentOps(['usage', 'budget', '--day', '10', '--task', '9'], false, t.io);
  const deps = { store: t.store, ledger: t.ledger, spawner: t.costly(0, 0), now: t.now };
  const s = await budgetStatus(deps, 'T-1', T0);
  assert.equal(s.stop, undefined);
  assert.deepEqual(s.warnings, ['warning: 85% of the daily budget of $10 is used ($8.50)', 'warning: 94% of the budget for T-1 of $9 is used ($8.50)']);
  await runAgentOps(['usage', 'budget', '--warn', '95'], false, t.io);
  assert.deepEqual((await budgetStatus(deps, 'T-1', T0)).warnings, [], 'nothing is within 5% yet');
  await runAgentOps(['usage', 'budget', '--day', '8'], false, t.io);
  assert.match((await budgetStatus(deps, 'T-1', T0)).stop ?? '', /the daily budget of \$8 is spent \(\$8\.50\)/);
});

test('unpriced usage is not counted, never guessed', async () => {
  const t = await setup();
  await t.ledger.append([{ id: 'x', ts: T0, provider: 'claude', model: 'sonnet', account: 'a', task: 'T', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costKind: 'unknown', source: 'run' }]);
  await runAgentOps(['usage', 'budget', '--day', '1'], false, t.io);
  assert.deepEqual(await budgetStatus({ store: t.store, ledger: t.ledger, spawner: t.costly(0, 0), now: t.now }, 'T', T0), { warnings: [] });
});

test('a run with continuations reads the usage ledger once', async () => {
  const t = await setup();
  await runAgentOps(['usage', 'budget', '--day', '100'], false, t.io);
  let reads = 0;
  const ledger = {
    readAll: async () => { reads++; return t.ledger.readAll(); },
    append: (rs: Parameters<LedgerStore['append']>[0]) => t.ledger.append(rs),
  } as unknown as LedgerStore;
  const deps = { store: t.store, ledger, spawner: t.costly(0.01, 0), now: t.now, gate: failing() };
  const outcome = await runTask(deps, { prompt: 'p', cwd: t.dir, verify: 'npm test', model: 'sonnet' });
  assert.equal(outcome.status, 'failed');
  assert.ok(t.spawns() > 1, 'the run continued at least once');
  assert.equal(reads, 1, 'the whole run read the ledger once, not once per attempt');
});

test('the budget command shows and sets every limit', async () => {
  const t = await setup();
  await runAgentOps(['usage', 'budget', '--run', '2', '--run-minutes', '30', '--run-tool-calls', '40', '--warn', '90'], false, t.io);
  assert.match(t.out.join('\n'), /A day is a UTC day/, 'the day rule is stated where the budget is set');
  t.out.length = 0;
  await runAgentOps(['usage', 'budget'], false, t.io);
  assert.match(t.out.join('\n'), /per run 2 .*one run 30 minute limit, no token limit \(in plus out\), no attempt limit \(retries and continuations count\), 40 tool-call limit \(for sessions and agents that report their tool calls; a sub-agent's calls count\); warning at 90%/);
  assert.equal(t.store.settings().budgets.runToolCalls, 40);
  assert.match(t.out.join('\n'), /A day is a UTC day: the daily budget resets at 00:00 UTC/);
  t.out.length = 0;
  await runAgentOps(['usage', 'budget', '--run', 'none'], false, t.io);
  assert.equal(t.store.settings().budgets.runUsd, undefined);
});

test('an attempt limit counts retries and stops the run before another provider launch', async () => {
  const t = await setup();
  await runAgentOps(['usage', 'budget', '--run-attempts', '2'], false, t.io);
  const deps = { store: t.store, ledger: t.ledger, spawner: t.costly(0.01, 0), now: t.now, gate: failing() };
  const outcome = await runTask(deps, { prompt: 'p', cwd: t.dir, verify: 'npm test', model: 'sonnet' });
  assert.equal(outcome.status, 'failed');
  assert.equal(t.spawns(), 2, 'a third launch did not start');
  assert.match(outcome.status === 'failed' ? outcome.reason : '', /the run attempt limit \(retries and continuations count\) of 2 is spent \(2\)/);
});

test('a token limit stops the run once input plus output tokens reach it, and the setting is shown', async () => {
  const t = await setup();
  await runAgentOps(['usage', 'budget', '--run-tokens', '1'], false, t.io);
  t.out.length = 0;
  await runAgentOps(['usage', 'budget'], false, t.io);
  assert.match(t.out.join('\n'), /1 token limit/);
  const deps = { store: t.store, ledger: t.ledger, spawner: t.costly(0.01, 0), now: t.now, gate: failing() };
  const outcome = await runTask(deps, { prompt: 'p', cwd: t.dir, verify: 'npm test', model: 'sonnet' });
  assert.equal(outcome.status, 'failed');
  assert.match(outcome.status === 'failed' ? outcome.reason : '', /the run token limit of 1 is spent/);
  assert.equal(t.spawns(), 1);
});
