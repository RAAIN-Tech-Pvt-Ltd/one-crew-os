// The model shown is the one that runs, not the words "account default".
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { configuredModel } from '../src/core/agentpane/model.ts';
import { AgentPane } from '../src/core/agentpane/pane.ts';
import { PaneStore } from '../src/core/agentpane/sessions.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'crew-model-'));

test('the configured model is read from each program’s own settings', () => {
  const home = temp();
  mkdirSync(join(home, '.claude'));
  mkdirSync(join(home, '.codex'));
  writeFileSync(join(home, '.claude', 'settings.json'), '{"model":"opus"}');
  writeFileSync(join(home, '.codex', 'config.toml'), 'model = "gpt-test"\n[profiles.x]\nmodel = "other"\n');
  assert.equal(configuredModel('claude', {}, home), 'opus');
  assert.equal(configuredModel('codex', {}, home), 'gpt-test');
  assert.equal(configuredModel('claude', {}, temp()), undefined);
});

test('a new session names the model last reported to its account', async () => {
  const store = new PaneStore(temp(), temp());
  const pane = new AgentPane(store.root, store);
  store.save({ ...pane.current('claude', 'claude'), activeModel: 'claude-test-1' });
  pane.pick(store.create('claude', 'claude'));
  const said = await pane.handle('/model', 'claude', 'claude', { root: store.root, call: async () => ({ entries: [] }) } as never);
  assert.match(said!, /^model: claude-test-1 /);
});
