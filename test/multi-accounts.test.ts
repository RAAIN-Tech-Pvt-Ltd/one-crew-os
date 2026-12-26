import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { readLine, turnCommand } from '../src/core/agentpane/adapters.ts';
import { accountEnv, addAccount, connectedAccounts } from '../src/core/agentpane/connect.ts';
import { history, listOutside } from '../src/core/agentpane/external.ts';
import { showTranscript } from '../src/core/agentpane/markdown.ts';
import { AgentPane, vendorArgs } from '../src/core/agentpane/pane.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'crew-multi-'));

test('every provider with a tab takes several accounts, each in folders of its own', async () => {
  const store = new AgentOpsStore(temp());
  for (const [provider, variable] of [['claude', 'CLAUDE_CONFIG_DIR'], ['codex', 'CODEX_HOME'], ['gemini', 'GEMINI_CLI_HOME'], ['opencode', 'XDG_DATA_HOME']] as const) {
    const [a, b] = [addAccount(provider, undefined, store), addAccount(provider, undefined, store)];
    assert.notEqual(a.configDir, b.configDir);
    assert.equal(accountEnv(a.id, {}, store)[variable], a.configDir);
    assert.equal(accountEnv(b.id, {}, store)[variable], b.configDir);
  }
  const open = accountEnv('opencode-2', {}, store);
  assert.ok(open.XDG_STATE_HOME!.startsWith(open.XDG_DATA_HOME!));
  // Running another provider leaves the shell's own folder settings alone.
  assert.equal(accountEnv('claude-2', { XDG_DATA_HOME: '/mine' }, store).XDG_DATA_HOME, '/mine');
  const shown = connectedAccounts(store);
  assert.equal(shown.length, 8);
});

test('OpenCode runs in the pane: read only unless edits are on, and its replies and usage are read', () => {
  assert.ok(turnCommand('opencode', { edits: false }).args.join(' ').includes('--agent plan'));
  assert.ok(!turnCommand('opencode', { edits: true, resume: 'ses_1' }).args.includes('plan'));
  assert.ok(turnCommand('opencode', { edits: true, resume: 'ses_1' }).args.join(' ').includes('--session ses_1'));
  assert.deepEqual(readLine('opencode', '{"type":"step_start","sessionID":"ses_1","part":{}}'), [{ kind: 'session', id: 'ses_1' }]);
  assert.deepEqual(readLine('opencode', '{"type":"text","part":{"type":"text","text":"ok"}}'), [{ kind: 'text', text: 'ok' }]);
  const end = readLine('opencode', '{"type":"step_finish","part":{"reason":"stop","cost":0,"tokens":{"input":10,"output":3,"cache":{"read":5,"write":0}}}}');
  assert.deepEqual(end.map((e) => e.kind), ['context', 'usage', 'done']);
  assert.deepEqual(vendorArgs('opencode'), ['auth', 'login', '--standalone']);
});

test('conversations held outside the product are listed for this workspace and carried on here', async () => {
  const home = temp();
  const root = temp();
  const dir = join(home, '.claude', 'projects', resolve(root).replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const line = (type: string, content: unknown) => JSON.stringify({ type, message: { content } });
  writeFileSync(join(dir, 'abc-1.jsonl'), [line('user', '<system>not typed</system>'), line('user', 'fix the build'), line('assistant', [{ type: 'text', text: 'Done.' }])].join('\n'));
  const gemini = join(home, '.gemini', 'tmp', 'w');
  mkdirSync(join(gemini, 'chats'), { recursive: true });
  writeFileSync(join(gemini, '.project_root'), root);
  writeFileSync(join(gemini, 'chats', 'session-1.jsonl'), [JSON.stringify({ sessionId: 'g-1' }), JSON.stringify({ type: 'user', content: [{ text: 'hello there' }] })].join('\n'));
  const codex = join(home, '.codex', 'sessions', '2026', '12', '05');
  mkdirSync(codex, { recursive: true });
  writeFileSync(join(codex, 'rollout-1.jsonl'), [JSON.stringify({ type: 'session_meta', payload: { id: 'c-1', cwd: root } }), JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: 'add a test' }] } })].join('\n'));

  const claude = await listOutside('claude', root, {}, home);
  assert.deepEqual(claude.map((o) => [o.id, o.title]), [['abc-1', 'fix the build']]);
  assert.deepEqual(history('claude', claude[0]!), ['', 'you> fix the build', 'Done.']);
  assert.equal((await listOutside('gemini', root, {}, home))[0]!.id, 'g-1');
  assert.equal((await listOutside('codex', root, {}, home))[0]!.title, 'add a test');
  assert.deepEqual((await listOutside('claude', temp(), {}, home)).map((o) => o.elsewhere), [true], 'from another folder it is another project’s');
  const open = await listOutside('opencode', root, {}, home, async () => JSON.stringify([{ id: 'ses_1', title: 'Greeting', directory: root, updated: 5 }]));
  assert.deepEqual(open.map((o) => o.id), ['ses_1']);

  const store = new PaneStore(root, temp());
  const pane = new AgentPane(root, store);
  pane.finder = async (p) => listOutside(p, root, {}, home);
  const client = { root, call: async () => ({ entries: [] }) } as never;
  assert.match((await pane.handle('/resume', 'claude', 'claude', client))!, /o1 {2}fix the build {3}\(outside\)/);
  assert.ok((pane.fold('outside'), pane.rows('claude', 'claude', 120, 24, []).some((r) => r.nav?.action === 'outside:abc-1')));
  assert.match((await pane.handle('/resume o1', 'claude', 'claude', client))!, /continues: fix the build/);
  assert.equal(pane.current('claude', 'claude').resume, 'abc-1');
  assert.deepEqual(pane.outsideOf('claude').map((o) => o.id), ['abc-1'], 'once opened it stays where it was listed');
});

test('a command\'s answer joins the conversation with its columns kept', () => {
  const store = new PaneStore(temp(), temp());
  const pane = new AgentPane(store.root, store);
  pane.record('claude', 'claude', 'usage report', ['name   tokens', '**not** markdown']);
  const rows = showTranscript(store.transcript(pane.current('claude', 'claude').id), 80).map((r) => r.text);
  assert.ok(rows.includes('❯ usage report'));
  assert.ok(rows.includes('  name   tokens'));
  assert.ok(rows.includes('  **not** markdown'));
});
