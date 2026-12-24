/** One task goes to another agent and its result comes back (#377), with a stand-in for each agent. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runAgentOps } from '../src/core/agentops/cli.ts';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { AgentPane } from '../src/core/agentpane/pane.ts';
import { PaneStore, type PaneSession } from '../src/core/agentpane/sessions.ts';
import { runTurn } from '../src/core/agentpane/turn.ts';
import { savePersonalPolicy } from '../src/core/routing/policy.ts';
import { CLAUDE_OK, fakeAgent } from './fixtures/fake-agent.ts';

/** No small model answers here, so the packet holds the conversation itself. */
const spawner: Spawner = async () => ({ code: 1, stdout: '', stderr: 'offline' });

/** Codex writes a file, runs a check and answers. */
const CODEX = `fs.writeFileSync('parser.test.ts','x');
say({type:'thread.started',thread_id:'t'+n});
say({type:'item.completed',item:{id:'i1',type:'command_execution',command:'npm test',exit_code:0,status:'completed'}});
say({type:'item.completed',item:{id:'i2',type:'agent_message',text:'Wrote the parser tests, answer '+n+'.'}});
say({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}});`;

function setup(mode?: 'ask' | 'auto' | 'pinned') {
  const root = mkdtempSync(join(tmpdir(), 'handover-')), home = mkdtempSync(join(tmpdir(), 'handover-home-')), bin = mkdtempSync(join(tmpdir(), 'handover-bin-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'start'], { cwd: root });
  const ops = new AgentOpsStore(join(home, 'agentops'));
  ops.saveAccounts((['claude', 'codex'] as const).map((provider, i) => ({ id: provider, provider, label: provider, auth: 'cli-default', priority: i + 1, enabled: true })));
  savePersonalPolicy(ops.home, { test: ['codex:heavy:high', 'claude'], docs: ['claude:light'] });
  const store = new PaneStore(root, home);
  const pane = new AgentPane(root, store);
  pane.ops = ops;
  const id = store.create('claude', 'claude').id;
  const claude = fakeAgent(bin, CLAUDE_OK, 'claude'), codex = fakeAgent(bin, CODEX, 'codex');
  const env = { ...process.env, ONECREW_HOME: home, ONECREW_AGENT_CLAUDE_COMMAND: claude.path, ONECREW_AGENT_CODEX_COMMAND: codex.path };
  const inHome = async <T>(f: () => Promise<T>): Promise<T> => {
    const before = process.env.ONECREW_HOME;
    process.env.ONECREW_HOME = home;
    try { return await f(); } finally { if (before === undefined) delete process.env.ONECREW_HOME; else process.env.ONECREW_HOME = before; }
  };
  const ask = (request: string) => inHome(async () => { const lines: string[] = []; store.put(id, request); const code = await runTurn(root, id, (t) => lines.push(t), env, store, { spawner }); return { code, text: lines.join('\n') }; });
  const client = { root, call: async (verb: string) => (verb === 'status' ? { entries: [] } : {}) } as never;
  const type = (line: string) => inHome(() => pane.handle(line, 'claude', 'claude', client));
  const turn = () => inHome(async () => { const lines: string[] = []; await runTurn(root, id, (t) => lines.push(t), env, store, { spawner }); return lines.join('\n'); });
  if (mode) store.save({ ...store.list()[0]!, mode });
  const session = (which = id): PaneSession => store.list().find((s) => s.id === which)!;
  return { root, home, ops, store, id, claude, codex, ask, type, turn, session };
}

test('in ask mode the packet is shown and nothing moves until yes; then the result and the changed files come back', async () => {
  const t = setup();
  const offer = await t.ask('Write tests for the parser');
  assert.match(offer.text, /-- test work prefers codex:heavy:high: codex \(gpt-6\.2-astra\) on account codex\. It would be given this:/);
  assert.match(offer.text, /\| ## Goal\n {2}\| Write tests for the parser\n/, 'the packet itself is shown');
  assert.match(offer.text, /hand it over\? yes/);
  assert.equal(t.claude.asked().length + t.codex.asked().length, 0, 'no agent was started');
  const back = await t.ask('yes');
  assert.equal(back.code, 0);
  assert.match(back.text, /-- handed to s2 on codex/);
  assert.match(back.text, /-- back from s2 \(codex · gpt-6\.2-astra · codex\)\nWrote the parser tests, answer 1\.\nfiles changed: parser\.test\.ts\nchecks: npm test passed\n-- done/);
  assert.match(t.codex.asked()[0]!.input, /## What to give back[\s\S]*## Request\nWrite tests for the parser$/);
  assert.equal(t.claude.asked().length, 0);
  assert.deepEqual(t.session('s2').parent, { id: t.id, why: 'test work prefers codex:heavy:high' });
  await t.ask('Update the README about it');
  assert.match(t.claude.asked()[0]!.input, /## Result from s2 \(codex\)[\s\S]*files changed: parser\.test\.ts/, 'the first agent is told what came back');
  await t.ask('Update the README again');
  assert.doesNotMatch(t.claude.asked()[1]!.input, /Result from s2/, 'once');
});

test('no does the task here, and any other request takes the offer away', async () => {
  const t = setup();
  await t.ask('Write tests for the parser');
  await t.ask('no');
  assert.equal(t.codex.asked().length, 0);
  assert.match(t.claude.asked()[0]!.input, /Write tests for the parser$/);
  assert.equal(t.session().handover, undefined);
  await t.ask('Write tests for the lexer');
  await t.ask('Update the README');
  assert.equal(t.session().handover, undefined);
  assert.equal(t.codex.asked().length, 0);
});

test('auto hands over without asking and uses the linked session again', async () => {
  const t = setup('auto');
  assert.match((await t.ask('Write tests for the parser')).text, /back from s2/);
  assert.match((await t.ask('Write tests for the lexer')).text, /back from s2[\s\S]*answer 2/);
  assert.equal(t.store.list().length, 2);
  assert.ok(t.codex.asked()[1]!.args.includes('resume'), 'the second task goes on in the same conversation');
  assert.ok(t.ops.auditEntries().some((e) => e.action === 'hand-over' && e.to === 's2'));
});

test('pinned never hands over, and neither does a session whose model is pinned', async () => {
  const t = setup('pinned');
  await t.ask('Write tests for the parser');
  assert.equal(t.claude.asked().length, 1);
  const m = setup('auto');
  await m.type('/model sonnet');
  await m.ask('Write tests for the parser');
  assert.deepEqual([m.claude.asked().length, m.codex.asked().length], [1, 0]);
});

test('a packet that would carry a secret is refused and nothing is handed over', async () => {
  for (const mode of ['ask', 'auto'] as const) {
    const t = setup(mode);
    const r = await t.ask('Write tests for the login with password: hunter2hunter2');
    assert.match(r.text, /! not handed over: the packet would carry something that looks like a secret/);
    assert.equal(t.codex.asked().length, 0, mode);
  }
});

test('/handover gives a task to a named agent, or says why it cannot', async () => {
  const t = setup('pinned');
  assert.equal(await t.type('/handover codex summarize the parser'), '');
  assert.match(await t.turn(), /handed to s2 on codex.*you asked for it[\s\S]*back from s2/);
  assert.match((await t.type('/handover gemini summarize it'))!, /not handed over: no gemini account is signed in here/);
  assert.match((await t.type('/handover'))!, /which agent, and what/);
  assert.match((await t.type('/mode auto'))!, /handed over and its result comes back/);
  assert.equal(t.session().mode, 'auto');
});

test('onecrew models mode sets what every session starts with', async () => {
  const t = setup();
  const out: string[] = [];
  const io = { out: (x: string) => out.push(x), err: () => undefined, store: t.ops, now: () => 0 };
  assert.equal(await runAgentOps(['models', 'mode', 'auto'], false, io), 0);
  assert.match((await t.ask('Write tests for the parser')).text, /back from s2/);
  assert.equal(await runAgentOps(['models', 'mode', 'sometimes'], false, io), 2);
});
