import './own-home.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readLine, turnCommand } from '../src/core/agentpane/adapters.ts';
import { addAccount } from '../src/core/agentpane/connect.ts';
import { AgentPane, inputBox } from '../src/core/agentpane/pane.ts';
import { signedIn } from '../src/core/agentpane/signed-in.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { runTurn } from '../src/core/agentpane/turn.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'crew-pane-'));

test('an agent reads only unless edits are on, and the request is never an argument', () => {
  assert.ok(!turnCommand('claude', { edits: false }).args.includes('--permission-mode'));
  assert.deepEqual(turnCommand('claude', { edits: true, resume: 'abc' }).args.slice(-4), ['--resume', 'abc', '--permission-mode', 'acceptEdits']);
  assert.ok(turnCommand('codex', { edits: false }).args.includes('read-only'));
});

test('Claude\'s stream is read into session, text, tools and sub-agents, and the unfamiliar is named', () => {
  assert.deepEqual(readLine('claude', '{"type":"system","subtype":"init","session_id":"abc"}'), [{ kind: 'session', id: 'abc' }]);
  assert.deepEqual(readLine('claude', '{"type":"assistant","parent_tool_use_id":"t1","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"a.ts"}}]}}'), [{ kind: 'tool', name: 'Read', detail: 'a.ts', sub: true, parent: 't1' }]);
  assert.deepEqual(readLine('claude', '{"type":"brand_new"}'), [{ kind: 'unknown', type: 'brand_new' }]);
});

test('a turn runs the agent with the shared context, keeps its conversation id and records the answer', async () => {
  const root = temp();
  const store = new PaneStore(root, temp());
  store.note('use tabs');
  const fake = join(root, 'fake.cjs');
  writeFileSync(fake, "let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{console.log(JSON.stringify({type:'system',session_id:'abc'}));console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:t.includes('use tabs')?'saw the notes':'no notes'}]}}));console.log(JSON.stringify({type:'result',session_id:'abc'}))})");
  const command = join(root, process.platform === 'win32' ? 'fake.cmd' : 'fake.sh');
  writeFileSync(command, process.platform === 'win32' ? `@node "${fake}"\r\n` : `#!/bin/sh\nexec node "${fake}"\n`, { mode: 0o755 });
  const s = store.create('claude', '');
  store.put(s.id, 'hello');
  assert.equal(await runTurn(root, s.id, () => undefined, { ...process.env, ONECREW_AGENT_CLAUDE_COMMAND: command, ONECREW_HOME: temp() }, store), 0);
  assert.deepEqual(store.transcript(s.id).filter(Boolean), ['you> hello', 'saw the notes', '-- done']);
  assert.equal(store.list()[0]!.resume, 'abc');
});

test('the tab switches sessions by command, asks through a background job, and opens the vendor\'s window', async () => {
  const store = new PaneStore(temp(), temp());
  const pane = new AgentPane('.', store);
  const calls: [string, unknown][] = [];
  const client = { root: '/w', call: async (m: string, p?: unknown) => { calls.push([m, p]); return m === 'status' ? { entries: [] } : {}; } };
  store.say(pane.current('claude', 'claude').id, ['you> the first request']);
  await pane.handle('session new', 'claude', 'claude', client as never);
  await pane.handle('session new', 'codex', 'codex', client as never);
  assert.match((await pane.handle('session 1', 'claude', 'claude', client as never))!, /session s1/);
  assert.equal(await pane.handle('review my changes', 'claude', 'claude', client as never), '');
  assert.deepEqual((calls.at(-1)![1] as { args: string[] }).args, ['agent', 'turn', 's1']);
  assert.equal(await pane.handle('home', 'claude', 'claude', client as never), null);
  const opened: string[] = [];
  await pane.handle('window', 'claude', 'claude', client as never, (p) => opened.push(p));
  assert.deepEqual(opened, ['claude']);
  const rows = pane.rows('claude', 'claude', 100, 8, ['agent:s1']);
  assert.ok(rows.some((r) => r.nav?.session === 's1' && r.nav.t.startsWith('▌')));
  assert.ok(!rows.some((r) => r.nav?.session === 's2'), 'a blank session that is not open is not listed');
});

test('a long conversation scrolls back, and the details list its sub-agents', () => {
  const store = new PaneStore(temp(), temp());
  const pane = new AgentPane('.', store);
  const s = pane.current('claude', 'claude');
  store.say(s.id, ['> Task search the tests', ...Array.from({ length: 50 }, (_, i) => `line ${i + 1}`)]);
  assert.equal(pane.rows('claude', 'claude', 100, 5, [])[4]!.left, 'line 50');
  assert.equal(pane.rows('claude', 'claude', 100, 5, [], 10)[4]!.left, 'line 40');
  // Under the session's two title rows.
  assert.equal(pane.rows('claude', 'claude', 100, 5, [], 999)[2]!.left, '● Task(search the tests)');
  pane.toggle('info');
  assert.ok(pane.rows('claude', 'claude', 100, 24, []).some((r) => r.info?.t.includes('1 search the')));
});

test('only a signed-in agent counts as set up', () => {
  const home = temp();
  assert.equal(signedIn('codex', { home, env: {} }), false);
  assert.equal(signedIn('codex', { home, env: { OPENAI_API_KEY: 'x' } }), true);
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude', '.credentials.json'), '{}');
  assert.equal(signedIn('claude', { home, env: {} }), true);
});

test('the input is a box with the cursor inside, and a refused tool says how to allow it', () => {
  const box = inputBox('hello', 60, 'claude', { id: 's1', provider: 'claude', edits: false }, false);
  assert.match(box.rows[0]!.text, /^╭─ ask claude · model .*─╮$/);
  assert.match(box.rows[1]!.text, /^│ > hello +│$/);
  assert.equal(box.column, 10);
  assert.ok(box.rows.every((r) => r.text.length <= 60));
  const events = readLine('claude', '{"type":"result","permission_denials":[{"tool_name":"Bash"}]}');
  assert.deepEqual(events[0], { kind: 'denied', tool: 'Bash' });
  assert.deepEqual(readLine('claude', '{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"hi"}}}'), [{ kind: 'delta', text: 'hi' }]);
});

test('a credential an agent prints never reaches the session transcript', () => {
  const store = new PaneStore(temp(), temp());
  const key = 'sk-' + 'abcdefghijklmnop1234';
  store.say('s1', [`the key is ${key}`, 'password: hunter2hunter2']);
  const text = store.transcript('s1').join('\n');
  assert.ok(!text.includes(key) && !text.includes('hunter2hunter2'));
  assert.match(text, /\[redacted\]/);
});

test('the sign-in on this computer, once chosen, runs as the shell has it, and an account that was removed does not run', async () => {
  const root = temp();
  const store = new PaneStore(root, temp());
  const fake = join(root, 'fake.cjs');
  writeFileSync(fake, "process.stdin.resume().on('end',()=>console.log(JSON.stringify({type:'result',session_id:'x'})))");
  const command = join(root, process.platform === 'win32' ? 'fake.cmd' : 'fake.sh');
  writeFileSync(command, process.platform === 'win32' ? `@node "${fake}"\r\n` : `#!/bin/sh\nexec node "${fake}"\n`, { mode: 0o755 });
  const s = store.create('claude', 'claude');
  store.put(s.id, 'hello');
  const env = { ...process.env, ONECREW_AGENT_CLAUDE_COMMAND: command };
  assert.equal(await runTurn(root, s.id, () => undefined, env, store), 1);
  assert.match(store.transcript(s.id).join('\n'), /account claude is not registered/);
  addAccount('claude', undefined, undefined, true);
  store.put(s.id, 'hello');
  assert.equal(await runTurn(root, s.id, () => undefined, env, store), 0, store.transcript(s.id).join('\n'));
});
