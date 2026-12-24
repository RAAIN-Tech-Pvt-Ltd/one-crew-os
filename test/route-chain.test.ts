import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runAgentOps } from '../src/core/agentops/cli.ts';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { LedgerStore } from '../src/core/ledger/store.ts';
import { dispatchAgent } from '../src/core/schedule/agent-run.ts';
import { parseRoutes, showRoutes } from '../src/core/routing/route.ts';
import { routeChain } from '../src/core/schedule/routes.ts';
import { validate, type Job } from '../src/core/schedule/schedule.ts';

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 6, 12);
const ok = (session: string) => JSON.stringify({ type: 'result', is_error: false, result: 'done', session_id: session, total_cost_usd: 0.4, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });
const job: Job = { id: 'chain', check: 'agent', agent: 'any', prompt: 'x', at: 'daily 02:00', budgetUsd: 2 };

async function ops(accounts: [string, string][]) {
  const home = mkdtempSync(join(tmpdir(), 'chain-'));
  const store = new AgentOpsStore(join(home, 'ops'));
  const clock = { t: NOW };
  const io = { out: () => undefined, err: () => undefined, store, now: () => clock.t, machine: 'box' };
  for (const [id, provider] of accounts) assert.equal(await runAgentOps(['account', 'add', id, '--provider', provider, '--login', `/cfg/${id}`], false, io), 0);
  store.saveAccounts(store.accounts().map((a, i) => ({ ...a, priority: i })));
  const dir = join(home, 'work');
  mkdirSync(dir, { recursive: true });
  return { home, dir, store, clock, ledger: new LedgerStore(store.ledgerRoot(), 'box'), done: () => rmSync(home, { recursive: true, force: true }) };
}
const limit = (o: { store: AgentOpsStore }, id: string, resetsInHours: number, at: number): unknown => o.store.recordCapacity(id, { rate_limits: { five_hour: { used_percentage: 100, resets_at: Math.round((at + resetsInHours * H) / 1000) } } }, at);
const deps = (dir: string, home: string) => ({ root: dir, onecrew: [], store: null, home, now: () => NOW });

test('routes are listed in the order to try, with the job defaults under each and fallbacks after, without repeats', () => {
  assert.deepEqual(parseRoutes('opus@one|opus@two|gemini:pro@g1'), [{ model: 'opus', account: 'one' }, { model: 'opus', account: 'two' }, { provider: 'gemini', model: 'pro', account: 'g1' }]);
  assert.throws(() => parseRoutes('opus||x'), /not a list of routes/);
  assert.throws(() => parseRoutes(Array.from({ length: 11 }, () => 'a').join('|')), /up to 10/);
  const j = { agent: 'claude', model: 'sonnet', routes: { plan: parseRoutes('opus@one|opus@two') }, fallback: parseRoutes('@three|codex') };
  assert.equal(showRoutes(routeChain(j, 'plan')), 'claude:opus@one | claude:opus@two | claude:sonnet@three | codex:sonnet', 'a fallback inherits the job model, and a provider of its own');
  assert.equal(showRoutes(routeChain(j, 'implement')), 'claude:sonnet | claude:sonnet@three | codex:sonnet');
  assert.equal(showRoutes(routeChain({ routes: { plan: parseRoutes('a|a') } }, 'plan')), 'a', 'a repeated route is tried once');
  assert.equal(showRoutes(routeChain({}, 'implement')), 'automatic');
});

test('validation accepts a list of routes per stage and fallbacks, and refuses an empty or oversized list', () => {
  const v = (extra: Partial<Job>) => validate({ version: 1, jobs: [{ ...job, ...extra }] });
  assert.equal(v({ routes: { plan: [{ model: 'opus', account: 'a' }, { model: 'opus', account: 'b' }] }, fallback: [{ provider: 'codex' }] }).ok, true);
  assert.equal(v({ routes: { plan: [] } }).ok, false);
  assert.equal(v({ fallback: Array.from({ length: 11 }, () => ({})) }).ok, false);
});

test('the first route with room does the work, in the order given, not the order the accounts were added', async () => {
  const o = await ops([['a', 'claude'], ['b', 'claude']]);
  try {
    const seen: string[] = [];
    const spawner: Spawner = async (_c, _a, opt) => { seen.push(opt.env.CLAUDE_CONFIG_DIR ?? ''); return { code: 0, stdout: ok('s'), stderr: '' }; };
    const run = dispatchAgent({ store: o.store, ledger: o.ledger, spawner, now: () => o.clock.t });
    const r = await run('p', o.dir, 30, deps(o.dir, o.home), { ...job, agent: 'claude', routes: { implement: parseRoutes('@b|@a') } }, 'implement');
    assert.equal(r.account, 'b');
  } finally { o.done(); }
});

test('an account at its limit hands over to the next route, and another provider takes over when the first is exhausted', async () => {
  const o = await ops([['a', 'claude'], ['b', 'claude'], ['c', 'codex']]);
  try {
    limit(o, 'a', 3, NOW);
    limit(o, 'b', 4, NOW);
    const run = dispatchAgent({ store: o.store, ledger: o.ledger, spawner: async () => ({ code: 0, stdout: ok('s'), stderr: '' }), now: () => o.clock.t });
    const viaFallback = await run('p', o.dir, 30, deps(o.dir, o.home), { ...job, agent: 'claude', routes: { implement: parseRoutes('opus@a|opus@b') }, fallback: parseRoutes('codex@c') }, 'implement');
    assert.equal(viaFallback.code, 0);
    assert.equal(viaFallback.account, 'c', 'both Claude accounts were at their limit, so the Codex account did it');
    assert.equal(o.store.queue().length, 0, 'no stray queue job is left to run the prompt a second time');
  } finally { o.done(); }
});

test('with every route at its limit the run waits for the earliest reset among them, and the queue stays empty', async () => {
  const o = await ops([['a', 'claude'], ['b', 'claude'], ['c', 'codex']]);
  try {
    limit(o, 'a', 5, NOW);
    limit(o, 'b', 2, NOW);
    limit(o, 'c', 3, NOW);
    let spawns = 0;
    const run = dispatchAgent({ store: o.store, ledger: o.ledger, spawner: async () => { spawns++; return { code: 0, stdout: ok('s'), stderr: '' }; }, now: () => o.clock.t });
    const r = await run('p', o.dir, 30, deps(o.dir, o.home), { ...job, agent: 'any', routes: { implement: parseRoutes('claude@a|claude@b') }, fallback: parseRoutes('codex@c') }, 'implement');
    assert.equal(r.code, 75);
    assert.equal(r.waitUntil, NOW + 2 * H, 'the account that resets first');
    assert.match(r.note ?? '', /every route is at its limit/);
    assert.equal(spawns, 0);
    assert.equal(o.store.queue().length, 0);
  } finally { o.done(); }
});
