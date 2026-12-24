import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { accountEnv, addAccount, connectedAccounts } from '../src/core/agentpane/connect.ts';
import { commandList } from '../src/ui/commands.ts';
import { countUse, ranked, readUsage } from '../src/ui/commands-tab.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'crew-cmds-'));

test('commands are searchable, narrowed to a tab, and the ones used most come first', () => {
  const all = commandList();
  const home = temp();
  assert.ok(ranked(all, {}, 'git').every((c) => /^(git|commit|pr|issue|release|flag)\b/.test(c.command)));
  assert.ok(ranked(all, {}, 'git').length > 0);
  assert.ok(ranked(all, {}, 'all', 'logs').length < all.length);
  const rare = all.at(-1)!.command.split(/[\s|]/)[0]!;
  countUse(`${rare} something private`, all, home);
  assert.deepEqual(Object.keys(readUsage(home)), [rare], 'only the name is kept');
  assert.equal(ranked(all, readUsage(home))[0]!.command.split(/[\s|]/)[0], rare);
});

test('each added account gets its own sign-in folder, and a provider without one is refused', async () => {
  const store = new AgentOpsStore(temp());
  const one = addAccount('claude', 'work', store);
  const two = addAccount('claude', 'home', store);
  assert.notEqual(one.configDir, two.configDir);
  assert.equal(accountEnv('work', {}, store).CLAUDE_CONFIG_DIR, one.configDir);
  assert.equal(accountEnv('home', {}, store).CLAUDE_CONFIG_DIR, two.configDir);
  assert.throws(() => addAccount('claude', 'work', store), /already exists/);
  assert.throws(() => addAccount('nothing', 'n', store), /which provider/);
  assert.deepEqual(connectedAccounts(store).map((a) => a.id), ['work', 'home']);
});
