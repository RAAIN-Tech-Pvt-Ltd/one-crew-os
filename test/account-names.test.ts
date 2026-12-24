import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { addAccount, connectedAccounts } from '../src/core/agentpane/connect.ts';
import { accountLines, accountStrip, connectCommand, pickAccount, preferred } from '../src/core/agentpane/pane.ts';

const temp = () => new AgentOpsStore(mkdtempSync(join(tmpdir(), 'crew-acct-')));

test('an account added without a name never takes the name of this computer\'s own sign-in', async () => {
  const store = temp();
  assert.equal(addAccount('claude', undefined, store).id, 'claude-2');
  assert.equal(addAccount('claude', undefined, store).id, 'claude-3');
  assert.throws(() => addAccount('claude', 'claude', store), /own sign-in/);
  assert.deepEqual(connectedAccounts(store), [{ id: 'claude-2', provider: 'claude' }, { id: 'claude-3', provider: 'claude' }]);
});

test('each chip names its provider in words, then the account or who its sign-in belongs to', () => {
  const strip = accountStrip([{ id: 'work', provider: 'claude' }, { id: 'claude', provider: 'claude', own: true, name: 'admin.co@example.com' }, { id: 'opencode', provider: 'opencode', own: true }], 'work', 160).text;
  assert.match(strip, /● Claude · work /);
  assert.match(strip, /○ Claude · admin\.co /);
  assert.match(strip, /○ OpenCode · default /);
});

test('login with no name asks which account when there are several, and names the one when there is one', () => {
  const started: string[] = [];
  const signIn = (a: { id: string }) => { started.push(a.id); return 'its sign-in is running here'; };
  const two = [{ id: 'claude', provider: 'claude', own: true }, { id: 'opencode', provider: 'opencode', own: true }];
  for (const line of ['account login', 'login']) {
    assert.deepEqual(connectCommand(line, two, signIn)?.choose, two, line);
    assert.deepEqual(started, [], 'nothing starts before the answer');
  }
  assert.deepEqual(accountLines(two), [' 1. Claude · default', ' 2. OpenCode · default']);
  assert.equal(pickAccount('2', two)?.id, 'opencode');
  assert.equal(connectCommand('account login opencode', two, signIn)?.account?.id, 'opencode');
  assert.match(connectCommand('login', [two[0]!], signIn)!.message, /^Claude · default: /);
  assert.deepEqual(started, ['opencode', 'claude']);
  const same = [{ id: 'work', provider: 'claude' }, { id: 'home', provider: 'claude' }];
  assert.deepEqual(connectCommand('login claude', same, signIn)?.choose, same, 'a provider with two accounts is not a choice');
  assert.match(connectCommand('login nobody', two, signIn)!.message, /no account 'nobody'/);
  assert.match(connectCommand('login', [], signIn)!.message, /no coding agent account yet/);
});

test('the default account opens first, then the one used last, then the first', () => {
  const list = [{ id: 'a', provider: 'claude' }, { id: 'b', provider: 'codex' }, { id: 'c', provider: 'opencode' }];
  assert.equal(preferred(list, 'b', 'c')?.id, 'b');
  assert.equal(preferred(list, undefined, 'c')?.id, 'c');
  assert.equal(preferred(list, 'removed', undefined)?.id, 'a');
  assert.equal(preferred([], 'b')?.id, undefined);
});

test('a tool without an account tab says how it is signed in and opened', () => {
  assert.throws(() => addAccount('copilot', undefined, temp()), /agent start copilot/);
  assert.equal(connectCommand('account add key --provider claude --key-env SOME_VARIABLE', [], () => ''), null);
});
