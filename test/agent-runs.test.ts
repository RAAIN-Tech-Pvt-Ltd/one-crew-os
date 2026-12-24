/** Every run says what kind of work it was and what decided that (#374), and no model is asked unless a person turned it on. */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { runStaged } from '../src/core/agentpane/stages.ts';
import { runTurn } from '../src/core/agentpane/turn.ts';
import { classifierOf } from '../src/core/agentops/small.ts';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { runAgentOps } from '../src/core/agentops/cli.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { LedgerStore } from '../src/core/ledger/store.ts';
import { runsCommand } from '../src/core/runs/cli.ts';
import { RunStore } from '../src/core/runs/store.ts';
import { CLAUDE_OK, fakeAgent } from './fixtures/fake-agent.ts';
import { recorded } from '../src/core/schedule/run-record.ts';

const temp = (): string => mkdtempSync(join(tmpdir(), 'agent-runs-'));

async function turn(request: string, kind?: 'research'): Promise<{ store: PaneStore; runs: RunStore; id: string }> {
  const root = temp(), home = temp();
  const { path } = fakeAgent(root, CLAUDE_OK);
  const store = new PaneStore(root, home);
  const s = store.create('claude', '');
  if (kind) store.save({ ...s, kind });
  store.put(s.id, request);
  const before = process.env.ONECREW_HOME;
  process.env.ONECREW_HOME = home;
  try { await runTurn(root, s.id, () => undefined, { ...process.env, ONECREW_HOME: home, ONECREW_AGENT_CLAUDE_COMMAND: path }, store); }
  finally { if (before === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = before; }
  return { store, runs: new RunStore(root, home), id: s.id };
}

test('a turn in the deck records the kind of its request, what decided it and how sure that is', async () => {
  const { runs, id } = await turn('Write tests for the invoice totals');
  const run = runs.latest(id)!;
  assert.deepEqual([run.kind, run.kindSource, run.kindConfidence], ['test', 'rules', 0.85]);
  const out: string[] = [];
  await runsCommand(['show', run.id], { out: (t) => out.push(t), store: runs });
  assert.match(out.join('\n'), /^kind test · from the words of the request · 85% sure$/m);
});

test('/kind holds for one request', async () => {
  const { runs, id, store } = await turn('Write tests for the invoice totals', 'research');
  assert.deepEqual([runs.latest(id)!.kind, runs.latest(id)!.kindSource], ['research', 'person']);
  assert.equal(store.list().find((s) => s.id === id)!.kind, undefined);
});

test('a staged run and an automation record the stage as their kind', async () => {
  const root = temp(), home = temp();
  const store = new PaneStore(root, home);
  const runs = new RunStore(root, home);
  const seen: (string | undefined)[] = [];
  const s = store.create('claude', 'claude');
  const res = await runStaged('add a page', s, root, home, { agent: async () => { seen.push(runs.latest(s.id)!.kind); return { code: 0, text: 'ok' }; }, git: () => ({ code: 0, out: '' }) }, runs);
  assert.ok(res.ok);
  assert.deepEqual(seen, ['plan', 'implement', 'review']);
  await recorded(async () => ({ code: 0 }))('x', root, 1, { root, home, onecrew: [], store: null } as never, { id: 'nightly', check: 'agent', at: 'manual' } as never, 'review');
  const job = runs.list().find((r) => r.job === 'nightly')!;
  assert.deepEqual([job.kind, job.kindSource, job.kindConfidence], ['review', 'work', 1]);
});

test('the small model is never called unless it is turned on, and then only for what nothing else decided', async () => {
  const store = new AgentOpsStore(join(temp(), 'ops'));
  const said: string[] = [];
  const io = { out: (t: string) => said.push(t), err: () => undefined, store, now: () => Date.now(), localModels: async () => null };
  assert.equal(await runAgentOps(['account', 'add', 'a', '--provider', 'claude', '--login', '/cfg/a'], false, io), 0);
  const prompts: string[] = [];
  const spawner: Spawner = async (_bin, args, o) => {
    prompts.push(`${args.join(' ')} ${o.input}`);
    return { code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: '{"kind":"docs","confidence":0.8}', session_id: 'k' }), stderr: '' };
  };
  const deps = { store, ledger: new LedgerStore(store.ledgerRoot(), 'box'), spawner };
  assert.equal(classifierOf(deps, temp()), undefined, 'off when nobody turned it on');
  assert.equal(await runAgentOps(['models', 'kinds', 'on'], false, io), 0);
  const ask = classifierOf(deps, temp())!;
  assert.deepEqual(await ask('the header, blue'), { kind: 'docs', confidence: 0.8 });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /--model haiku/, 'the light model');
  assert.ok(prompts[0]!.length < 4_000, 'under 1,000 tokens');
  assert.equal(await runAgentOps(['models', 'kinds', 'off'], false, io), 0);
  assert.equal(classifierOf(deps, temp()), undefined);
});
