import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { turnCommand } from '../src/core/agentpane/adapters.ts';
import { AgentPane } from '../src/core/agentpane/pane.ts';
import { pendingAsk, refusal, reply } from '../src/core/agentpane/permit.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { assessRequest } from '../src/core/agentpane/tier.ts';
import { RunStore } from '../src/core/runs/store.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'crew-permit-'));
const call = (id: number) => ({ id, method: 'tools/call', params: { name: 'approve', arguments: { tool_name: 'Bash', input: { command: 'npm run build' } } } });
const decision = (r: unknown) => JSON.parse((r as { result: { content: { text: string }[] } }).result.content[0]!.text) as { behavior: string; updatedInput?: unknown };
const until = async (ready: () => boolean) => { for (let i = 0; i < 400 && !ready(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(ready()); };

test('a tool asked for during a reply waits for yes, no or always typed in the Agents tab', async () => {
  const store = new PaneStore(temp(), temp());
  const pane = new AgentPane('.', store);
  const client = { root: '/w', call: async () => { throw new Error('an answer starts nothing'); } };
  const s = pane.current('claude', 'claude');
  for (const [typed, behavior] of [['yes', 'allow'], ['no', 'deny'], ['always', 'allow']] as const) {
    const waiting = reply(store, s.id, call(1), 5000, 10);
    await until(() => pendingAsk(store, s.id) === 'Bash');
    assert.ok(store.transcript(s.id).some((l) => l === '? Bash npm run build'));
    await pane.handle(typed, 'claude', 'claude', client as never);
    const d = decision(await waiting);
    assert.equal(d.behavior, behavior);
    if (behavior === 'allow') assert.deepEqual(d.updatedInput, { command: 'npm run build' });
    assert.equal(pendingAsk(store, s.id), null);
  }
  assert.deepEqual(store.list()[0]!.allowed, ['Bash']);
});

test('no answer is a refusal, and only claude is given the question tool', async () => {
  const store = new PaneStore(temp(), temp());
  assert.equal(decision(await reply(store, 's1', call(2), 40, 10)).behavior, 'deny');
  assert.equal(await reply(store, 's1', { method: 'notifications/initialized' }), null);
  const permit = { config: '/c.json', tool: 'mcp__onecrew__approve' };
  assert.ok(turnCommand('claude', { edits: false, permit }).args.includes('--permission-prompt-tool'));
  assert.ok(!turnCommand('codex', { edits: false, permit }).args.includes('--permission-prompt-tool'));
});

test('the command serves the protocol on standard input and output', async () => {
  const root = temp();
  const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/onecrew.js', import.meta.url)), 'agent', 'permit', 's1'], { cwd: root, env: { ...process.env, ONECREW_HOME: temp() }, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout });
  const first = new Promise<string>((r) => lines.once('line', r));
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })}\n`);
  assert.equal((JSON.parse(await first) as { result: { serverInfo: { name: string } } }).result.serverInfo.name, 'onecrew');
  child.stdin.end();
  assert.equal(await new Promise((r) => child.on('exit', r)), 0);
});

const tool = (id: number, name: string, input: Record<string, unknown>) => ({ id, method: 'tools/call', params: { name: 'approve', arguments: { tool_name: name, input } } });

test('a low-risk request is not asked about, a high-risk one shows its tier and is recorded on the run with the decision', async () => {
  const store = new PaneStore(temp(), temp());
  const pane = new AgentPane('.', store);
  const s = pane.current('claude', 'claude');
  const runs = new RunStore(store.root, store.home);
  const run = runs.create({ session: s.id, provider: 'claude', account: 'claude', request: 'clean up' });
  runs.move(run.id, 'EXECUTING', 'working');
  assert.equal(decision(await reply(store, s.id, tool(1, 'Read', { file_path: 'a.ts' }), 200, 10)).behavior, 'allow', 'a read needs no prompt');
  assert.equal(decision(await reply(store, s.id, tool(2, 'Bash', { command: 'git status' }), 200, 10)).behavior, 'allow', 'an ordinary check needs no prompt');
  assert.equal(pendingAsk(store, s.id), null);
  assert.equal(runs.get(run.id)!.approvals.length, 0, 'low risk leaves no approval record');

  const client = { root: '/w', call: async () => { throw new Error('an answer starts nothing'); } };
  const waiting = reply(store, s.id, tool(3, 'Bash', { command: 'rm -rf build' }), 5000, 10);
  await until(() => pendingAsk(store, s.id) === 'Bash');
  assert.equal(runs.get(run.id)!.state, 'WAITING_FOR_APPROVAL', 'a question put to a person is where the run is');
  const shown = store.transcript(s.id).join('\n');
  assert.match(shown, /HIGH risk/);
  assert.match(shown, /reversible:\s+no/);
  assert.match(shown, /always is not offered for high risk/);
  await pane.handle('always', 'claude', 'claude', client as never);
  assert.equal(decision(await waiting).behavior, 'allow');
  assert.equal(runs.get(run.id)!.state, 'EXECUTING', 'the answer returns the run to the work it was doing');
  assert.equal(store.list().find((x) => x.id === s.id)?.allowed, undefined, 'a high-risk answer of always is not remembered');
  const recorded = runs.get(run.id)!.approvals;
  assert.deepEqual(recorded.map((a) => a.decision), ['requested', 'allowed']);
  const events = runs.events(run.id).filter((e) => e.type === 'approval');
  assert.equal(events[0]!.data.tier, 'high');
  assert.equal(events[1]!.data.answer, 'yes');
});

test('a protected file is high risk, an ordinary one medium; modify asks for another way and cancel ends the run', async () => {
  const root = temp();
  mkdirSync(join(root, '.onecrew'));
  writeFileSync(join(root, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, protectedPaths: [{ glob: '.env', why: 'a secret file', instead: 'use .env.example' }] }));
  const store = new PaneStore(root, temp());
  const pane = new AgentPane('.', store);
  const s = pane.current('claude', 'claude');
  const runs = new RunStore(store.root, store.home);
  const run = runs.create({ session: s.id, provider: 'claude', account: 'claude', request: 'x' });
  runs.move(run.id, 'EXECUTING', 'working');
  assert.equal(assessRequest(root, 'Edit', { file_path: join(root, '.env') }).tier, 'high');
  assert.equal(assessRequest(root, 'Edit', { file_path: join(root, 'src', 'a.ts') }).tier, 'medium');
  assert.equal(assessRequest(root, 'Write', { file_path: join(tmpdir(), 'elsewhere.txt') }).tier, 'high', 'outside the workspace');
  const client = { root: '/w', call: async () => { throw new Error('no'); } };
  const w1 = reply(store, s.id, tool(1, 'Edit', { file_path: join(root, 'src', 'a.ts') }), 5000, 10);
  await until(() => pendingAsk(store, s.id) === 'Edit');
  await pane.handle('modify', 'claude', 'claude', client as never);
  const d = JSON.parse((await w1 as { result: { content: { text: string }[] } }).result.content[0]!.text) as { behavior: string; message: string };
  assert.equal(d.behavior, 'deny');
  assert.match(d.message, /different way/);
  const w2 = reply(store, s.id, tool(2, 'Edit', { file_path: join(root, 'src', 'b.ts') }), 5000, 10);
  await until(() => pendingAsk(store, s.id) === 'Edit');
  assert.equal(runs.get(run.id)!.state, 'WAITING_FOR_APPROVAL', 'the second question also holds the run');
  await pane.handle('cancel', 'claude', 'claude', client as never);
  assert.equal(JSON.parse(((await w2) as { result: { content: { text: string }[] } }).result.content[0]!.text).behavior, 'deny');
  assert.equal(runs.get(run.id)!.state, 'CANCELLED', 'cancel ends the run, and it is not reported completed');
  assert.deepEqual(runs.get(run.id)!.approvals.map((a) => a.decision), ['requested', 'refused', 'requested', 'refused']);
});

test('a question left unanswered refuses the tool and returns the run to its work; a created run is not put on hold', async () => {
  const store = new PaneStore(temp(), temp());
  const s = { id: 's9' };
  const runs = new RunStore(store.root, store.home);
  const run = runs.create({ session: s.id, provider: 'claude', account: 'claude', request: 'x' });
  runs.move(run.id, 'INSPECTING', 'reading the code');
  assert.equal(decision(await reply(store, s.id, tool(1, 'Edit', { file_path: 'src/a.ts' }), 40, 10)).behavior, 'deny');
  assert.equal(runs.get(run.id)!.state, 'INSPECTING', 'no answer refuses the tool and the run carries on');
  assert.deepEqual(runs.get(run.id)!.approvals.map((a) => a.decision), ['requested', 'refused']);

  const fresh = runs.create({ session: s.id, provider: 'claude', account: 'claude', request: 'y' });
  assert.equal(decision(await reply(store, s.id, tool(2, 'Edit', { file_path: 'src/b.ts' }), 40, 10)).behavior, 'deny');
  assert.equal(runs.get(fresh.id)!.state, 'CREATED', 'a run that never entered a working state is not put on hold');
});

test('a reply that was refused a tool says whether the person said no or nobody answered', async () => {
  const store = new PaneStore(temp(), temp());
  store.say('s1', ['you> build it']);
  await reply(store, 's1', call(1), 40, 10);
  const lines = store.transcript('s1');
  assert.match(lines.at(-1)!, /^ {2}answered: nobody, in 1 min$/);
  assert.match(refusal(lines, 'Bash')!, /^! Bash was not allowed\. Its question was not answered in time\. To allow it: allow Bash/);
  const no = ['you> before', '? Bash x', '  answered: nobody, in 10 min', 'you> build it', '? Bash npm ci', '  answered: yes', '? Bash npm run build', '> Read a', '  answered: no'];
  assert.equal(refusal(no, 'Bash'), '-- refused: you answered no to Bash');
  assert.equal(refusal(no, 'Write'), undefined, 'a tool refused without a question keeps the plain message');
  assert.equal(refusal(no.slice(0, 6), 'Bash'), undefined);
});
