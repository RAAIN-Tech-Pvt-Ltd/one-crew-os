/** Each turn in the deck runs on the model its kind of work is given (#376), and says so only when that changes. */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { capabilityProblem, CAPABILITIES } from '../src/core/agentops/capabilities.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { AgentPane } from '../src/core/agentpane/pane.ts';
import { routeTurn } from '../src/core/agentpane/route-turn.ts';
import { PaneStore, type PaneSession } from '../src/core/agentpane/sessions.ts';
import { runTurn } from '../src/core/agentpane/turn.ts';
import type { Provider } from '../src/core/capacity/accounts.ts';
import { kindOf } from '../src/core/routing/kinds.ts';
import { savePersonalPolicy, type Policy } from '../src/core/routing/policy.ts';
import { RunStore } from '../src/core/runs/store.ts';
import { CLAUDE_OK, fakeAgent } from './fixtures/fake-agent.ts';

const LISTS: Policy = { plan: ['claude:heavy:high'], docs: ['claude:light:low'], implement: ['claude:standard'] };

function setup(policy: Policy = LISTS, accounts: Provider[] = ['claude']) {
  const root = mkdtempSync(join(tmpdir(), 'turn-')), home = mkdtempSync(join(tmpdir(), 'turn-home-'));
  const ops = new AgentOpsStore(join(home, 'agentops'));
  ops.saveAccounts(accounts.map((provider, i) => ({ id: provider, provider, label: provider, auth: 'cli-default', priority: i + 1, enabled: true })));
  savePersonalPolicy(ops.home, policy);
  const store = new PaneStore(root, home);
  const pane = new AgentPane(root, store);
  const id = store.create('claude', 'claude').id;
  const agent = fakeAgent(mkdtempSync(join(tmpdir(), 'turn-bin-')), CLAUDE_OK);
  const session = (): PaneSession => store.list().find((s) => s.id === id)!;
  const client = { root, call: async () => ({ entries: [] }) } as never;
  const type = (line: string) => pane.handle(line, 'claude', 'claude', client);
  const ask = async (request: string): Promise<{ model?: string; effort?: string; notices: string[] }> => {
    const before = process.env.ONECREW_HOME, lines: string[] = [];
    process.env.ONECREW_HOME = home;
    try { store.put(id, request); await runTurn(root, id, (t) => lines.push(t), { ...process.env, ONECREW_AGENT_CLAUDE_COMMAND: agent.path }, store); }
    finally { if (before === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = before; }
    const args = agent.asked().at(-1)!.args;
    const flag = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
    return { model: flag('--model'), effort: flag('--effort'), notices: lines.filter((l) => / work: using | work prefers /.test(l)) };
  };
  return { root, home, ops, store, id, agent, session, type, ask };
}

test('a planning request then a docs request run on the heavy and the light model, with one line for each switch', async () => {
  const t = setup();
  assert.deepEqual(await t.ask('Plan the move to gRPC'), { model: 'opus', effort: 'high', notices: ['-- plan work: using opus at high effort (your list; /model <name> pins one)'] });
  assert.deepEqual(await t.ask('Plan the second part too'), { model: 'opus', effort: 'high', notices: [] }, 'nothing is said while the model stays');
  const docs = await t.ask('Update the README');
  assert.deepEqual([docs.model, docs.effort, docs.notices.length], ['haiku', 'low', 1]);
  assert.ok(t.agent.asked().at(-1)!.args.includes('--resume'), 'the same conversation goes on');
  const run = new RunStore(t.root, t.home).latest(t.id)!;
  assert.deepEqual([run.kind, run.model], ['docs', 'haiku']);
});

test('a model pinned with /model is used for every turn until /model auto', async () => {
  const t = setup();
  assert.match((await t.type('/model sonnet'))!, /stays on sonnet until \/model auto/);
  for (const request of ['Plan the move', 'Update the README']) assert.deepEqual(await t.ask(request), { model: 'sonnet', effort: undefined, notices: [] });
  await t.type('/model auto');
  assert.equal((await t.ask('Plan the rest')).model, 'opus');
  await t.type('/model default');
  assert.deepEqual(await t.ask('Update the README'), { model: undefined, effort: undefined, notices: [] });
});

test('mixed requests do not flip the model back and forth, and /kind is the person’s word', async () => {
  const t = setup();
  await t.ask('Plan the move');
  await t.ask('Update the README');
  assert.equal((await t.ask('Plan the next step')).model, 'haiku', 'planning was two turns ago: not yet');
  assert.equal((await t.ask('Plan the step after')).model, 'opus', 'planning twice in a row is a switch');
  assert.equal((await t.ask('the header, blue')).model, 'opus', 'a request nobody can name a kind for changes nothing');
  await t.type('/kind docs');
  assert.equal((await t.ask('Plan the last one')).model, 'haiku');
});

test('a conversation never moves to a model that cannot hold it, and says why', async () => {
  const t = setup();
  await t.ask('Plan the move');
  t.store.save({ ...t.session(), context: { used: 350_000, window: 1_000_000 } });
  const r = await t.ask('Update the README');
  assert.equal(r.model, 'opus');
  assert.match(r.notices[0]!, /docs work prefers claude:light:low, but this conversation keeps its model: haiku holds 200,000 tokens, and this conversation has 350,000/);
});

test('without a list a session keeps the model its account starts with', async () => {
  assert.deepEqual(await setup({}).ask('Plan the move'), { model: undefined, effort: undefined, notices: [] });
});

test('an agent that cannot change model in a conversation keeps it and says why', () => {
  const t = setup();
  const table = { ...CAPABILITIES, claude: { ...CAPABILITIES.claude, modelSwitch: { state: 'unsupported' as const, note: 'the stand-in cannot' } } };
  const r = routeTurn({ ...t.session(), resume: 'c1', routed: { model: 'opus' }, kinds: ['plan'] }, kindOf('Update the README'), t.ops, t.root, Date.now(), (p, n) => capabilityProblem(p, n, table));
  assert.equal(r.model, 'opus');
  assert.match(r.notice!, /keeps its model: claude cannot carry a conversation on with another model: the stand-in cannot/);
});

test('a route on another agent is given back and not taken', () => {
  const t = setup({ plan: ['codex:heavy', 'claude:heavy'] }, ['claude', 'codex']);
  const r = routeTurn(t.session(), kindOf('Plan the move'), t.ops, t.root, Date.now());
  assert.deepEqual([r.elsewhere?.account.id, r.elsewhere?.model, r.model], ['codex', 'gpt-6.2-astra', undefined]);
  const only = setup({ plan: ['codex:heavy', 'claude:heavy'] });
  const own = routeTurn(only.session(), kindOf('Plan the move'), only.ops, only.root, Date.now());
  assert.equal(own.model, 'opus', 'nobody is signed in to Codex, so the next route is taken');
  assert.match(own.passed[0]!.why, /no codex account is signed in here/);
});

test('every agent’s record says how a resumed conversation takes a new model, with the command and the date', () => {
  for (const p of ['claude', 'codex', 'gemini', 'opencode'] as const) {
    const e = CAPABILITIES[p].modelSwitch;
    assert.match(e.note, /--model <name>, .* \d+\.\d+\.\d+, checked \d{4}-\d{2}-\d{2}$/, p);
  }
});
