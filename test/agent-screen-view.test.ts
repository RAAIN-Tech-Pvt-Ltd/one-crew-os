import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readLine } from '../src/core/agentpane/adapters.ts';
import { identify, readIdentity } from '../src/core/agentpane/identity.ts';
import { showTranscript } from '../src/core/agentpane/markdown.ts';
import { accountStrip, AgentPane, inputBox } from '../src/core/agentpane/pane.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';

test('markdown is shown as headings, lists, tables and code, not as its punctuation', () => {
  const rows = showTranscript(['## Plan', '- **one** uses `npm test`', '| a | b |', '|---|---|', '| 1 | two |', '```js', 'const x = **1**;', '```', '> Read a.ts', '-- done'], 60);
  assert.deepEqual(rows.map((r) => r.text), ['Plan', '• one uses npm test', 'a │ b  ', '──┼────', '1 │ two', '┌ js', '│ const x = **1**;', '└', '', '● Read(a.ts)', '']);
  assert.ok(rows[1]!.spans.some((s) => s.t === 'one' && s.bold));
  for (const r of showTranscript(['- ' + 'word '.repeat(30), 'x'.repeat(70)], 24)) assert.ok(r.text.length <= 24, r.text);
});

test('a request is on screen before the program starts, with what is happening under it', async () => {
  const store = new PaneStore(mkdtempSync(join(tmpdir(), 'crew-view-')), mkdtempSync(join(tmpdir(), 'crew-view-home-')));
  const pane = new AgentPane(store.root, store);
  const session = pane.current('claude', 'claude');
  let seen = '';
  const client = { root: store.root, call: async (m: string) => { if (m === 'runAgent') seen = pane.rows('claude', 'claude', 100, 20, []).map((r) => r.left).join('\n'); return { entries: [] }; } };
  await pane.handle('explain this', 'claude', 'claude', client as never);
  assert.match(seen, /❯ explain this[\s\S]*\d+s · thinking/);
  assert.equal(store.transcript(session.id).filter((l) => l === 'you> explain this').length, 1);
});

test('the box names the model and how full the conversation is', () => {
  const events = [...readLine('claude', JSON.stringify({ type: 'assistant', message: { content: [], usage: { input_tokens: 10, cache_read_input_tokens: 49_990 } } })), ...readLine('claude', JSON.stringify({ type: 'result', modelUsage: { m: { contextWindow: 200_000 } } }))];
  assert.deepEqual(events.filter((e) => e.kind === 'context'), [{ kind: 'context', used: 50_000 }, { kind: 'context', window: 200_000 }]);
  const top = inputBox('', 100, 'work', { id: 's1', provider: 'claude', edits: false, activeModel: 'claude-x', context: { used: 50_000, window: 200_000 }, limit: 52 }, false, 'a notice').rows[0]!.text;
  assert.match(top, /ask work · model claude-x · thinking default.*◔ context 25%.*◑ 5h limit 52%/);
  assert.equal(top.length, 98);
});

test('an account is called by what it is signed in as', async () => {
  assert.deepEqual(readIdentity('{"loggedIn":true,"email":"a@example.test","subscriptionType":"pro"}'), { name: 'a@example.test', plan: 'pro' });
  assert.deepEqual(readIdentity('{"loggedIn":false}'), { signedOut: true });
  assert.equal(readIdentity('not json'), null);
  const accounts = await identify([{ id: 'claude-2', provider: 'claude', own: true }, { id: 'claude', provider: 'claude' }], async (a) => (a.own ? { name: 'a@example.test', plan: 'pro' } : { signedOut: true }));
  const tabs = accountStrip(accounts, 'claude-2', 160);
  const strip = tabs.text;
  // The open tab is marked by its text colour, over the same light line as the others.
  assert.doesNotMatch(tabs.under, /━/);
  assert.match(strip.slice(tabs.active.from - 1, tabs.active.to), /● Claude · a /);
  assert.doesNotMatch(strip, /example\.test|this computer| pro /, 'who and what plan are in the details, not the tab');
  assert.match(strip, /● Claude · a [\s\S]*○ Claude · default · signed out/);
});

test('a session is headed by its title, apart from what was said in it', () => {
  const store = new PaneStore(mkdtempSync(join(tmpdir(), 'crew-head-')), mkdtempSync(join(tmpdir(), 'crew-head-home-')));
  const pane = new AgentPane(store.root, store);
  const session = pane.current('claude', 'claude');
  store.save({ ...session, title: 'what changed' });
  store.say(session.id, Array.from({ length: 40 }, (_, i) => `line ${i}`));
  const rows = pane.rows('claude', 'claude', 100, 12, [], 5);
  assert.match(rows[0]!.left, /^▌ what changed {3}s1$/);
  assert.match(rows[1]!.left, /^▔+$/);
  assert.ok(rows[0]!.spans!.some((s) => s.bold));
});

test('the account’s email, plan, limits and context are in the details, not in its tab', () => {
  const store = new PaneStore(mkdtempSync(join(tmpdir(), 'crew-about-')), mkdtempSync(join(tmpdir(), 'crew-about-home-')));
  const pane = new AgentPane(store.root, store);
  const s = pane.current('claude', 'claude');
  store.save({ ...s, context: { used: 50_000, window: 200_000 } });
  pane.accounts = [{ id: 'claude', provider: 'claude', own: true, name: 'a@example.test', plan: 'pro' }];
  pane.toggle('info');
  const side = pane.rows('claude', 'claude', 120, 30, []).map((r) => r.info?.t).join('\n');
  assert.match(side, /Account · claude[\s\S]*a@example\.test[\s\S]*plan +pro[\s\S]*5 hours[\s\S]*week[\s\S]*context +50k \/ 200k \(25%\)/);
  assert.match(side, /Changed files[\s\S]*This run[\s\S]*Account · claude/);
});
