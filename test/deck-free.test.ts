// A deck session at its account's limit is offered a free model, and `continue free` carries it on (#82).
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pickFree, refusedFree, stoppedAtLimit } from '../src/core/agentpane/free.ts';
import { AgentPane } from '../src/core/agentpane/pane.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { runTurn } from '../src/core/agentpane/turn.ts';
import type { Spawner } from '../src/core/agentops/providers.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import type { Account } from '../src/core/capacity/accounts.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'crew-deckfree-'));
const open: Account = { id: 'open', provider: 'opencode', label: 'open', auth: 'cli-login', configDir: '/cfg/open', priority: 5, enabled: true };
const models: Spawner = async () => ({ code: 0, stdout: 'opencode/one-free\nopencode/two-free\nopencode/paid\n', stderr: '' });

function ops(trusted: string[], accounts: Account[] = [open]): AgentOpsStore {
  const store = new AgentOpsStore(temp());
  store.saveAccounts(accounts);
  store.saveSettings({ ...store.settings(), freeModels: { filter: 'eu-us', trusted: trusted.map((model) => ({ provider: 'opencode', model, hosting: 'us' as const, source: 'https://example.test/m', reviewed: '2026-12-01' })) } });
  return store;
}

test('a limit is told apart from other failures', () => {
  assert.ok(stoppedAtLimit('Claude AI usage limit reached|4102444800'));
  assert.ok(stoppedAtLimit('Error: 429 Too Many Requests'));
  assert.ok(!stoppedAtLimit('Invalid API key'));
  assert.ok(!stoppedAtLimit('TypeError: x is not a function'));
});

test('a turn that stops at the limit offers continue free; one that fails otherwise does not', async () => {
  for (const [said, offered] of [['Claude AI usage limit reached', true], ['something broke', false]] as const) {
    const root = temp();
    const store = new PaneStore(root, temp());
    const fake = join(root, 'fake.cjs');
    writeFileSync(fake, `process.stdin.resume().on('end',()=>{console.error(${JSON.stringify(said)});process.exitCode=1})`);
    const command = join(root, process.platform === 'win32' ? 'fake.cmd' : 'fake.sh');
    writeFileSync(command, process.platform === 'win32' ? `@node "${fake}"\r\n` : `#!/bin/sh\nexec node "${fake}"\n`, { mode: 0o755 });
    const s = store.create('claude', '');
    store.put(s.id, 'fix the bug');
    assert.equal(await runTurn(root, s.id, () => undefined, { ...process.env, ONECREW_AGENT_CLAUDE_COMMAND: command }, store), 1);
    const last = store.transcript(s.id).filter(Boolean).at(-1)!;
    assert.equal(/Type continue free/.test(last), offered, last);
  }
});

test('continue free carries the session on to a trusted free model with the request it stopped on', async () => {
  const root = temp();
  const store = new PaneStore(root, temp());
  const pane = new AgentPane(root, store);
  pane.ops = ops(['opencode/two-free']);
  pane.spawner = models;
  const calls: { method: string; args?: unknown }[] = [];
  const client = { root, call: async (method: string, args?: unknown) => { calls.push({ method, args }); return { entries: [] }; } };
  const from = { ...store.create('claude', 'main'), edits: true };
  store.save(from);
  store.say(from.id, ['you> fix the bug', '     in parser.ts', '-- failed (exit 1)']);
  const said = await pane.handle('continue free', 'main', 'claude', client as never);
  const made = store.list().find((s) => s.from === from.id)!;
  assert.ok(made, said ?? '');
  assert.deepEqual([made.provider, made.account, made.model, made.edits], ['opencode', 'open', 'opencode/two-free', true]);
  assert.match(said ?? '', /carries on .* on opencode\/two-free with account open/);
  assert.equal(store.take(made.id), 'fix the bug\nin parser.ts');
  assert.deepEqual((calls.find((c) => c.method === 'runAgent')!.args as { args: string[] }).args, ['agent', 'turn', made.id]);
  assert.ok(store.transcript(made.id).some((l) => /does not ask before each tool/.test(l)), 'an editing session is told OpenCode does not ask');
});

test('with nothing trusted, or no OpenCode account, nothing moves and the person is told what is missing', async () => {
  const none = await pickFree(ops([]), temp(), models);
  assert.ok('problem' in none && /2 free model\(s\) are not on your trusted list/.test(none.problem));
  const noAccount = await pickFree(ops(['opencode/two-free'], []), temp(), models);
  assert.ok('problem' in noAccount && /account add opencode/.test(noAccount.problem));

  const root = temp();
  const store = new PaneStore(root, temp());
  const pane = new AgentPane(root, store);
  pane.ops = ops([]);
  pane.spawner = models;
  const from = store.create('claude', 'main');
  store.say(from.id, ['you> fix the bug']);
  const said = await pane.handle('continue free', 'main', 'claude', { root, call: async () => assert.fail('nothing starts') } as never);
  assert.match(said ?? '', /not on your trusted list/);
  assert.ok(!store.list().some((s) => s.provider === 'opencode'));
});

test('a free model chosen in the deck still has to pass the trust filter', () => {
  const store = ops(['opencode/two-free']);
  assert.equal(refusedFree(store, 'opencode/two-free'), undefined);
  assert.equal(refusedFree(store, 'anthropic/paid-model'), undefined);
  assert.match(refusedFree(store, 'opencode/one-free') ?? '', /not on the trusted list/);
});
