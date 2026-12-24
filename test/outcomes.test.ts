// Run outcomes are stored, reported by kind and model, capped by a phase budget, and suggest a cheaper tier only when it has earned it.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runAgentOps } from '../src/core/agentops/cli.ts';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { runTask } from '../src/core/agentops/runner.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { LedgerStore } from '../src/core/ledger/store.ts';
import { outcomeRows, suggestions, type Run } from '../src/core/routing/outcomes.ts';
import type { ModelEntry } from '../src/core/routing/router.ts';

const NOW = Date.UTC(2026, 11, 4);
const catalog: ModelEntry[] = [
  { provider: 'claude', model: 'haiku', tier: 'light', relativeCost: 1, contextTokens: 200000 },
  { provider: 'claude', model: 'sonnet', tier: 'standard', relativeCost: 3, contextTokens: 200000 },
  { provider: 'claude', model: 'opus', tier: 'heavy', relativeCost: 10, contextTokens: 200000 },
];
const run = (model: string, outcome: string, gateFailures = 0, kind = 'implement', at = NOW - 1000): Run => ({ at, action: 'run', kind, phase: 'implement', model, outcome, gateFailures, ms: 4000 });
const many = (n: number, model: string, o = 'done', gf = 0): Run[] => Array.from({ length: n }, () => run(model, o, gf));

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'crew-outcomes-'));
  const store = new AgentOpsStore(join(dir, 'ops'));
  const out: string[] = [];
  const io = { out: (t: string) => out.push(t), err: (t: string) => out.push(t), store, now: () => NOW, machine: 'box', has: async (c: string) => c === 'claude' };
  return { dir, store, ledger: new LedgerStore(store.ledgerRoot(), 'box'), out, io };
}

const ok = JSON.stringify({ type: 'result', is_error: false, result: 'ok', session_id: 's' });

test('a run’s outcome is stored with its kind, model, tier and retries, and appears in the report', async () => {
  const t = setup();
  await runAgentOps(['account', 'add', 'a', '--provider', 'claude', '--login', join(t.dir, 'login')], false, t.io);
  let gate = 0;
  const spawner: Spawner = async () => ({ code: 0, stdout: ok, stderr: '' });
  await runTask({ store: t.store, ledger: t.ledger, spawner, now: () => NOW, gate: async () => ({ code: gate++ === 0 ? 1 : 0, output: 'x' }) }, { prompt: 'p', cwd: t.dir, verify: 'npm test', signals: { kind: 'implement', fileCount: 3 } });
  const stored = t.store.auditEntries().filter((e) => (e as { action?: string }).action === 'run') as unknown as (Run & { tier?: string })[];
  assert.equal(stored.length, 1);
  assert.deepEqual([stored[0]!.kind, stored[0]!.outcome, stored[0]!.gateFailures], ['implement', 'done', 1]);
  assert.ok(stored[0]!.model && stored[0]!.tier, 'model and tier are recorded');
  assert.equal(await runAgentOps(['usage', 'outcomes'], true, t.io), 0, t.out.join('\n'));
  const rep = JSON.parse(t.out.at(-1)!) as { rows: { kind: string; runs: number; retried: number; clean: number; passRate: number }[] };
  assert.deepEqual([rep.rows[0]!.kind, rep.rows[0]!.runs, rep.rows[0]!.retried, rep.rows[0]!.clean, rep.rows[0]!.passRate], ['implement', 1, 1, 0, 0], 'a retried run is not clean');
});

test('a phase retry cap stops a run that keeps failing its check, and asks', async () => {
  const t = setup();
  await runAgentOps(['account', 'add', 'a', '--provider', 'claude', '--login', join(t.dir, 'login')], false, t.io);
  assert.equal(await runAgentOps(['usage', 'phase-budget', 'implement', '--retries', '0'], false, t.io), 0);
  let spawns = 0;
  const spawner: Spawner = async () => { spawns++; return { code: 0, stdout: ok, stderr: '' }; };
  const outcome = await runTask({ store: t.store, ledger: t.ledger, spawner, now: () => NOW, gate: async () => ({ code: 1, output: 'still red' }) }, { prompt: 'p', cwd: t.dir, verify: 'npm test', signals: { kind: 'implement' } });
  assert.equal(outcome.status, 'failed');
  assert.match(outcome.status === 'failed' ? outcome.reason : '', /after 0 retries \(the implement retry cap\); stopping for a person to decide/);
  assert.equal(spawns, 1, 'no retry ran');
  // without a cap the default of two escalations applies
  assert.equal(await runAgentOps(['usage', 'phase-budget', 'implement', '--retries', 'none'], false, t.io), 0);
  spawns = 0;
  await runTask({ store: t.store, ledger: t.ledger, spawner, now: () => NOW, gate: async () => ({ code: 1, output: 'red' }) }, { prompt: 'p', cwd: t.dir, verify: 'npm test', signals: { kind: 'implement' } });
  assert.equal(spawns, 3);
});

test('a tier cap stops a run that needs a dearer model, naming how to raise it', async () => {
  const t = setup();
  await runAgentOps(['account', 'add', 'a', '--provider', 'claude', '--login', join(t.dir, 'login')], false, t.io);
  await runAgentOps(['usage', 'phase-budget', 'plan', '--max-tier', 'light'], false, t.io);
  let spawns = 0;
  const spawner: Spawner = async () => { spawns++; return { code: 0, stdout: ok, stderr: '' }; };
  const out = await runTask({ store: t.store, ledger: t.ledger, spawner, now: () => NOW }, { prompt: 'plan it', cwd: t.dir, signals: { kind: 'plan' } });
  assert.equal(out.status, 'failed');
  assert.match(out.status === 'failed' ? out.reason : '', /plan work is capped at the light tier.*phase-budget plan --max-tier/);
  assert.equal(spawns, 0, 'nothing ran');
  assert.equal(await runAgentOps(['usage', 'phase-budget', 'plan', '--max-tier', 'bogus'], false, t.io), 2);
});

test('a setting naming an uncatalogued model under a capped phase is stopped with the same shape', async () => {
  const t = setup();
  await runAgentOps(['account', 'add', 'a', '--provider', 'claude', '--login', join(t.dir, 'login')], false, t.io);
  await runAgentOps(['usage', 'phase-budget', 'plan', '--max-tier', 'light'], false, t.io);
  // The person's own setting names a model no catalog entry lists; nothing shows it is affordable, so it is refused.
  const { savePersonalPolicy } = await import('../src/core/routing/policy.ts');
  savePersonalPolicy(t.store.home, { plan: ['claude:mystery-model'] });
  let spawns = 0;
  const spawner: Spawner = async () => { spawns++; return { code: 0, stdout: ok, stderr: '' }; };
  const out = await runTask({ store: t.store, ledger: t.ledger, spawner, now: () => NOW }, { prompt: 'plan it', cwd: t.dir, signals: { kind: 'plan' } });
  assert.equal(out.status, 'failed');
  const reason = out.status === 'failed' ? out.reason : '';
  assert.match(reason, /plan work is capped at the light tier.*phase-budget plan --max-tier.*or pass --model to choose/);
  assert.match(reason, /\(mystery-model\)/);
  assert.equal(spawns, 0, 'nothing ran');
});

test('a cheaper tier is suggested only after ten clean runs on it', () => {
  const heavy = many(14, 'opus');
  const nine = outcomeRows([...heavy, ...many(9, 'haiku')], catalog, NOW, 30);
  assert.deepEqual(suggestions(nine), [], 'nine clean runs are not enough');
  const ten = outcomeRows([...heavy, ...many(10, 'haiku')], catalog, NOW, 30);
  const s = suggestions(ten);
  assert.equal(s.length, 1);
  assert.match(s[0]!, /implement: haiku \(light\) finished 10 runs cleanly; most implement work still runs on opus \(heavy\)/);
  const dirty = outcomeRows([...heavy, ...many(10, 'haiku', 'done', 1)], catalog, NOW, 30);
  assert.deepEqual(suggestions(dirty), [], 'runs that needed a retry are not clean');
  const moved = outcomeRows([...heavy, ...many(9, 'haiku'), { ...run('haiku', 'done'), hops: 1 }], catalog, NOW, 30);
  assert.deepEqual(suggestions(moved), [], 'a run that moved to another account is not clean either');
  const old = outcomeRows([...heavy, ...Array.from({ length: 10 }, () => run('haiku', 'done', 0, 'implement', NOW - 90 * 86_400_000))], catalog, NOW, 30);
  assert.deepEqual(suggestions(old), [], 'only recent runs count');
  const same = outcomeRows([...many(14, 'sonnet'), ...many(12, 'opus')], catalog, NOW, 30);
  assert.deepEqual(suggestions(same), [], 'a dearer tier is never suggested');
});
