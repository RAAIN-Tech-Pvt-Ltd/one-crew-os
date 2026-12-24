// Each phase gets the model it was given, a failed check still escalates, and the KPIs come only from what was recorded.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runAgentOps } from '../src/core/agentops/cli.ts';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { runTask } from '../src/core/agentops/runner.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { kpis } from '../src/core/ledger/kpi.ts';
import { LedgerStore } from '../src/core/ledger/store.ts';
import { choiceFor, type PolicyKey } from '../src/core/routing/policy.ts';
import { DEFAULT_CATALOG } from '../src/core/routing/router.ts';
import { stepPhase } from '../src/core/workflows/cli.ts';
import { WORKFLOWS } from '../src/core/workflows/templates.ts';

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'crew-models-'));
  mkdirSync(join(dir, '.onecrew'), { recursive: true });
  writeFileSync(join(dir, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, project: 'm' }));
  const store = new AgentOpsStore(join(dir, 'ops'));
  const ledger = new LedgerStore(store.ledgerRoot(), 'testbox');
  const out: string[] = [];
  const io = { out: (t: string) => out.push(t), err: (t: string) => out.push(t), store, now: () => Date.now(), machine: 'testbox', has: async (c: string) => c === 'claude' };
  const calls: string[][] = [];
  const spawner: Spawner = async (_c, args) => {
    calls.push(args);
    return { code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: 'ok', session_id: `s${calls.length}`, total_cost_usd: 0.25, usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 300 } }), stderr: '' };
  };
  const cmd = (...a: string[]) => { out.length = 0; return runAgentOps(a, false, io); };
  return { dir, store, ledger, out, io, calls, spawner, cmd };
}

const choice = (key: PolicyKey, provider: string, home: string, from: string) => choiceFor(key, provider, home, from, DEFAULT_CATALOG);
const flag = (args: string[], name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

test('a preset gives planning the strong model and building the faster one, and the effort is passed on', async () => {
  const t = setup();
  await t.cmd('account', 'add', 'a', '--provider', 'claude', '--login', join(t.dir, 'login'));
  assert.equal(await t.cmd('models', 'preset', 'balanced'), 0);
  const deps = { store: t.store, ledger: t.ledger, spawner: t.spawner };
  await runTask(deps, { prompt: 'plan it', cwd: t.dir, signals: { kind: 'plan' } });
  await runTask(deps, { prompt: 'build it', cwd: t.dir, signals: { kind: 'implement', fileCount: 20 } });
  assert.deepEqual([flag(t.calls[0]!, '--model'), flag(t.calls[0]!, '--effort')], ['opus', 'high']);
  assert.deepEqual([flag(t.calls[1]!, '--model'), flag(t.calls[1]!, '--effort')], ['sonnet', 'medium']);
  await runTask(deps, { prompt: 'x', cwd: t.dir, model: 'haiku', signals: { kind: 'plan' } });
  assert.equal(flag(t.calls[2]!, '--model'), 'haiku', 'a model named on the run wins');
});

test('a failed check escalates past the setting', async () => {
  const t = setup();
  await t.cmd('account', 'add', 'a', '--provider', 'claude', '--login', join(t.dir, 'login'));
  await t.cmd('models', 'prefer', 'implement', 'claude:haiku:low');
  let gate = 0;
  await runTask({ store: t.store, ledger: t.ledger, spawner: t.spawner, gate: async () => ({ code: gate++ === 0 ? 1 : 0, output: 'no' }) }, { prompt: 'p', cwd: t.dir, verify: 'npm test' });
  assert.equal(flag(t.calls[0]!, '--model'), 'haiku');
  assert.notEqual(flag(t.calls[1]!, '--model'), 'haiku', 'the retry is routed higher');
});

test('your setting wins over the project, a closer project folder over the repository, and nothing is invented', async () => {
  const t = setup();
  await t.cmd('models', 'prefer', 'review', 'claude:sonnet', '--shared', '--cwd', t.dir);
  const web = join(t.dir, 'apps', 'web');
  mkdirSync(join(web, '.onecrew'), { recursive: true });
  writeFileSync(join(web, '.onecrew', 'standards.json'), JSON.stringify({ models: { review: ['claude:opus:high'] } }));
  assert.deepEqual(choice('review', 'claude', t.store.home, t.dir), { model: 'sonnet', source: 'project', route: 'claude:sonnet' });
  assert.deepEqual(choice('review', 'claude', t.store.home, web), { model: 'opus', effort: 'high', source: 'project', route: 'claude:opus:high' });
  await t.cmd('models', 'prefer', 'review', 'claude:haiku');
  assert.equal(choice('review', 'claude', t.store.home, web)?.model, 'haiku');
  await t.cmd('models', 'reset', 'review');
  assert.equal(choice('review', 'claude', t.store.home, web)?.source, 'project');
  assert.equal(choice('plan', 'codex', t.store.home, t.dir), undefined, 'other agents keep their own default');
  assert.equal(await t.cmd('models', 'prefer', 'plan', 'claude:opus; rm -rf /'), 2);
  assert.equal(await t.cmd('models', 'prefer', 'nope', 'claude:opus'), 2);
});

test('workflow steps take the planning model to think and the building model to change files', () => {
  const feature = WORKFLOWS.find((w) => w.id === 'feature')!;
  const by = Object.fromEntries(feature.steps.filter((s) => s.kind === 'agent').map((s) => [s.id, stepPhase(s)]));
  assert.deepEqual(by, { identify: 'plan', analyze: 'plan', plan: 'plan', implement: 'implement', verify: 'plan', review: 'review' });
});

test('every run is on the audit trail and the KPIs are made only of what was recorded', async () => {
  const t = setup();
  await t.cmd('account', 'add', 'a', '--provider', 'claude', '--login', join(t.dir, 'login'));
  await t.cmd('models', 'preset', 'balanced');
  const deps = { store: t.store, ledger: t.ledger, spawner: t.spawner };
  await runTask(deps, { prompt: 'p', cwd: t.dir, signals: { kind: 'plan' }, itemId: 'W-1' });
  await runTask({ ...deps, gate: async () => ({ code: 1, output: 'no' }) }, { prompt: 'p', cwd: t.dir, verify: 'x' });
  assert.equal(await t.cmd('usage', 'kpi'), 0);
  const text = t.out.join('\n');
  assert.match(text, /finished\s+50%\s+1 of 2 runs/);
  assert.match(text, /sent back by a check\s+50%/);
  assert.match(text, /plan\s+1\s+1\s+\S+\s+opus/);
  assert.match(text, /known cost\s+\$1\.00/);
  assert.equal(await t.cmd('usage', 'audit'), 0);
  assert.match(t.out.join('\n'), /action=run phase=plan[^\n]*model=opus[^\n]*outcome=done[^\n]*task=W-1/);
  const empty = kpis([], [], Date.now(), 30);
  assert.ok(empty.kpis.every((k) => k.value === 'missing' || k.value === '0'), 'nothing recorded means nothing claimed');
});
