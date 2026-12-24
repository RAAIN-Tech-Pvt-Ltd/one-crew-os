/** A sub-agent runs on the model its own list gives it, or on its parent's, and the run says which (#379). */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { runTask } from '../src/core/agentops/runner.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { runTurn } from '../src/core/agentpane/turn.ts';
import { LedgerStore } from '../src/core/ledger/store.ts';
import { savePersonalPolicy } from '../src/core/routing/policy.ts';
import { readDefinition } from '../src/core/routing/subagents.ts';
import { RunStore } from '../src/core/runs/store.ts';
import { timelineLines } from '../src/core/runs/timeline.ts';
import { fakeAgent } from './fixtures/fake-agent.ts';

const EXPLORER = '---\nname: explorer\ndescription: Read-only investigation: find where something lives.\ntools: Read, Grep\n---\n\nRead only.\n';
const CLAUDE = `const start=(id,type,model)=>say({type:'assistant',message:{content:[{type:'tool_use',id,name:'Agent',input:{description:'look',subagent_type:type,...(model?{model}:{})}}]}});
say({type:'system',session_id:'c1',model:'claude-opus'});start('t1','explorer');start('t2','architect');start('t3','explorer','sonnet');say({type:'result',session_id:'c1',is_error:false,result:'ok'});`;
const OPENCODE = `say({type:'step_start',sessionID:'ses_1',part:{}});say({type:'tool_use',part:{id:'p1',tool:'task',state:{status:'completed',input:{description:'look',subagent_type:'explorer'}}}});say({type:'step_finish',part:{reason:'stop',tokens:{}}});`;

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'subs-')), home = mkdtempSync(join(tmpdir(), 'subs-home-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  mkdirSync(join(root, '.claude', 'agents'), { recursive: true });
  writeFileSync(join(root, '.claude', 'agents', 'explorer.md'), EXPLORER);
  const ops = new AgentOpsStore(join(home, 'agentops'));
  ops.saveAccounts((['claude', 'opencode'] as const).map((provider, i) => ({ id: provider, provider, label: provider, auth: 'cli-default', priority: i + 1, enabled: true })));
  savePersonalPolicy(ops.home, { 'agent:explorer': ['claude:light:low'], 'agent:ghost': ['claude:light'], plan: ['claude:heavy'] });
  const store = new PaneStore(root, home);
  const turn = async (provider: 'claude' | 'opencode', body: string) => {
    const agent = fakeAgent(mkdtempSync(join(tmpdir(), 'subs-bin-')), body);
    const id = store.create(provider, provider).id;
    // The plan's list names Claude, so an OpenCode session would offer to hand the task over.
    if (provider === 'opencode') store.save({ ...store.list().find((s) => s.id === id)!, mode: 'pinned' });
    const before = process.env.ONECREW_HOME;
    process.env.ONECREW_HOME = home;
    try { store.put(id, 'Plan the move'); await runTurn(root, id, () => undefined, { ...process.env, [`ONECREW_AGENT_${provider.toUpperCase()}_COMMAND`]: agent.path }, store); }
    finally { if (before === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = before; }
    const runs = new RunStore(root, home), run = runs.latest(id)!;
    return { args: agent.asked()[0]!.args, run, events: runs.events(run.id, 0, 1000) };
  };
  return { root, home, ops, turn };
}
const definitions = (args: string[]) => JSON.parse(readFileSync(args[args.indexOf('--agents') + 1]!, 'utf8')) as Record<string, Record<string, unknown>>;

test('agent:explorer sets that sub-agent’s model in its definition for Claude Code, and the file is left as it was', async () => {
  const t = setup();
  const { args, run, events } = await t.turn('claude', CLAUDE);
  assert.deepEqual(definitions(args), { explorer: { prompt: 'Read only.', description: 'Read-only investigation: find where something lives.', tools: ['Read', 'Grep'], model: 'haiku', effort: 'low' } }, 'a list for a sub-agent with no definition is passed over');
  assert.equal(readFileSync(join(t.root, '.claude', 'agents', 'explorer.md'), 'utf8'), EXPLORER);
  assert.deepEqual(events.filter((e) => e.type === 'subagent').map((e) => [e.data.name, e.data.model, e.data.why]), [
    ['explorer', 'haiku', 'your list: claude:light:low'],
    ['architect', 'claude-opus', 'ran on parent model: no list for it'],
    ['explorer', 'sonnet', 'the agent chose it for this call'],
  ]);
  assert.match(timelineLines(run, events).join('\n'), /sub-agent explorer on haiku: your list: claude:light:low/);
});

test('an agent that takes no model for a sub-agent records that it ran on the parent’s', async () => {
  const { args, events } = await setup().turn('opencode', OPENCODE);
  assert.ok(!args.includes('--agents'));
  assert.deepEqual(events.filter((e) => e.type === 'subagent').map((e) => e.data.why), ['ran on parent model: opencode takes no model for a sub-agent']);
});

test('dispatched work passes the same definitions', async () => {
  const t = setup();
  const calls: string[][] = [];
  const spawner: Spawner = async (_b, args) => { calls.push(args); return { code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: 'ok' }), stderr: '' }; };
  await runTask({ store: t.ops, ledger: new LedgerStore(t.ops.ledgerRoot(), 'box'), spawner }, { prompt: 'plan', cwd: t.root, signals: { kind: 'plan' } });
  assert.equal(definitions(calls[0]!).explorer!.model, 'haiku');
});

test('a definition is read with its lists, quotes and body, and a file without front matter is not one', () => {
  assert.deepEqual(readDefinition('---\ndescription: "A: b"\ntools:\n  - Read\n  - Bash\nmaxTurns: 5\nmodel: opus\n---\nBody\n'), { prompt: 'Body', description: 'A: b', tools: ['Read', 'Bash'], maxTurns: 5 });
  assert.equal(readDefinition('just text'), undefined);
});
