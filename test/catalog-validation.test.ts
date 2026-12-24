// A custom models.json is checked at load: wrong entries are named and refused, an emptied catalog is an explicit
// state, and a model name containing a colon can be expressed.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AgentOpsStore } from '../src/core/agentops/store.ts';
import { parseRoute, showRoute } from '../src/core/routing/route.ts';

const good = { provider: 'claude', model: 'haiku', tier: 'light', relativeCost: 1, contextTokens: 200_000 };

function storeWith(content: unknown): { store: AgentOpsStore; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'crew-catalog-'));
  const file = join(dir, 'models.json');
  if (typeof content === 'string') writeFileSync(file, content); else writeFileSync(file, JSON.stringify(content));
  return { store: new AgentOpsStore(dir), done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('a wrong entry is named and refused at load, nothing silently reverts', () => {
  const bad = storeWith([good, { ...good, model: 'x', tier: 'cheap', relativeCost: -1, contextTokens: 'lots' }]);
  try {
    assert.throws(() => bad.store.catalog(), (e: Error) =>
      /models\.json\[1\]\.tier/.test(e.message) && /models\.json\[1\]\.relativeCost/.test(e.message) && /models\.json\[1\]\.contextTokens/.test(e.message));
  } finally { bad.done(); }

  const stray = storeWith([{ ...good, mystery: 1 }]); // unknown extra fields are not the shape's to police
  try { assert.equal(stray.store.catalog()[0]!.model, 'haiku'); } finally { stray.done(); }

  const broken = storeWith('{ not json');
  try { assert.throws(() => broken.store.catalog(), /not valid JSON/); } finally { broken.done(); }
});

test('an emptied catalog is an explicit state, not a silent revert', () => {
  const empty = storeWith([]);
  try { assert.throws(() => empty.store.catalog(), /holds an empty catalog/); } finally { empty.done(); }
  const nulled = storeWith(null); // `null` is read as "nothing edited", not an emptied list
  try { assert.equal(nulled.store.catalog().length > 0, true); } finally { nulled.done(); }
});

test('a model name containing a colon can be chosen, and its catalog entry loads', () => {
  // After the agent's name, only a trailing :low|medium|high is not part of the model's.
  assert.deepEqual(parseRoute('opencode:ollama/llama3.2:3b'), { provider: 'opencode', model: 'ollama/llama3.2:3b' });
  assert.deepEqual(parseRoute('opencode:ollama/llama3.2:3b:high@one'), { provider: 'opencode', model: 'ollama/llama3.2:3b', effort: 'high', account: 'one' });
  assert.equal(showRoute(parseRoute('opencode:ollama/llama3.2:3b:high@one')), 'opencode:ollama/llama3.2:3b:high@one');
  const local = storeWith([{ provider: 'ollama', model: 'llama3.2:3b', tier: 'light', relativeCost: 0, contextTokens: 131_072, local: true, privacy: 'local' }]);
  try { assert.equal(local.store.catalog()[0]!.model, 'llama3.2:3b'); } finally { local.done(); }
});
