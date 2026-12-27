// The Context tab lists what every connected account has loaded and used, and stays where it is on its row.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { accountLoads, instructionFiles } from '../src/core/agentpane/loaded.ts';
import { accountStrip, CONTEXT, HISTORY, OVERVIEW } from '../src/core/agentpane/pane.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { contextRows } from '../src/ui/contextview.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'crew-loaded-'));

test('each account is listed with its window, its variable-selected folder and the instruction files it reads', async () => {
  const root = temp();
  const home = temp();
  writeFileSync(join(root, 'AGENTS.md'), 'x'.repeat(2000));
  assert.deepEqual(instructionFiles('codex', root, {}, home), [{ name: 'AGENTS.md', size: 2000 }]);
  const store = new PaneStore(root, temp());
  store.save({ ...store.create('codex', 'work'), title: 'a task', context: { used: 500, window: 1000 } });
  const loads = await accountLoads(root, [{ id: 'work', provider: 'codex', plan: 'plus' }], store, Date.now(), new AgentOpsStore(temp()));
  const text = contextRows(store, 100, [], 'work', { loads, changes: '' }).map((r) => r.text).join('\n');
  assert.match(text, /Accounts \(1\)/);
  assert.match(text, /program\s+codex · plan plus/);
  assert.match(text, /window\s+500 tokens of 1000 \(50%\) in s1/);
  assert.match(text, /AGENTS\.md\s+2\.0 kB/);
});

test('a saved order never moves Context and History from beside Overview', () => {
  const ids = accountStrip([{ id: 'a', provider: 'claude' }, { id: 'b', provider: 'codex' }], OVERVIEW, 200, undefined, ['b', CONTEXT, 'a']).hits.map((h) => h.id);
  assert.deepEqual(ids, [OVERVIEW, CONTEXT, HISTORY, 'b', 'a', '+add']);
});
