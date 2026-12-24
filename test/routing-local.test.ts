// Local models in routing: a sensitive item never leaves the machine, light work prefers the local model, and a
// failed gate escalates to a cloud model unless the item may not leave.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TASK_KINDS } from '../src/core/routing/kinds.ts';
import { localCatalog, localTier, projectSensitive, routeModel, selectModel, type ModelEntry } from '../src/core/routing/router.ts';
import { defaultOptions, saveOptions } from '../src/core/standards/options.ts';
import { WorkStore } from '../src/core/work/store.ts';
import { addItem, markSensitive } from '../src/core/work/ops.ts';

const cloud: ModelEntry[] = [
  { provider: 'claude', model: 'haiku', tier: 'light', relativeCost: 1, contextTokens: 200_000 },
  { provider: 'claude', model: 'sonnet', tier: 'standard', relativeCost: 3, contextTokens: 200_000 },
  { provider: 'claude', model: 'opus', tier: 'heavy', relativeCost: 8, contextTokens: 200_000 },
];
const local = localCatalog([
  { name: 'llama3.2:3b', parameterSize: '3B', contextTokens: 131_072 },
  { name: 'qwen3:32b', parameterSize: '32B', contextTokens: 40_960 },
]);
const catalog = [...cloud, ...local];

test('a sensitive item is never routed to a cloud model, across every task kind', () => {
  const kinds = TASK_KINDS;
  for (const kind of kinds) {
    const route = routeModel({ kind, sensitive: true }, catalog, { providers: ['claude', 'ollama'] });
    assert.ok('decision' in route, `${kind} has a local model to use`);
    if ('decision' in route) {
      assert.equal(route.decision.provider, 'ollama', `${kind} stays local`);
      assert.equal(route.decision.privacy, 'local');
      assert.match(route.decision.reasons.join('\n'), /marked sensitive: only a model on this machine/);
    }
  }
  // The same work without a local server is refused, never quietly sent to the cloud.
  const refused = routeModel({ kind: 'implement', sensitive: true }, cloud, { providers: ['claude'] });
  assert.ok('refused' in refused);
  if ('refused' in refused) assert.match(refused.refused, /may not leave this machine/);
});

test('a cloud override is refused for sensitive work, and a local one is honored', () => {
  const route = routeModel({ kind: 'implement', sensitive: true }, catalog, { providers: ['claude', 'ollama'] }, { model: 'claude/opus', source: 'run-flag' });
  assert.ok('decision' in route);
  if ('decision' in route) {
    assert.equal(route.decision.provider, 'ollama');
    assert.match(route.decision.reasons[0] ?? '', /override claude\/opus is not on this machine, so it is refused for sensitive work/);
  }
  const chosen = selectModel({ kind: 'implement', sensitive: true }, catalog, { providers: ['claude', 'ollama'] }, { model: 'ollama/qwen3:32b', source: 'profile' });
  assert.equal(chosen?.model, 'qwen3:32b');
  assert.equal(chosen?.overridden, 'profile');
});

test('light work prefers the local model when one answers, and falls back when none does', () => {
  const up = selectModel({ kind: 'trivial' }, catalog, { providers: ['claude', 'ollama'] });
  assert.equal(up?.provider, 'ollama', 'the local light model is chosen before the cloud one');
  assert.match(up?.reasons.join('\n') ?? '', /kept on this machine/);
  const down = selectModel({ kind: 'trivial' }, cloud, { providers: ['claude'] });
  assert.deepEqual([down?.provider, down?.model, down?.privacy], ['claude', 'haiku', 'cloud']);
});

test('a failed gate escalates to a cloud model, unless the item is sensitive', () => {
  const escalated = selectModel({ kind: 'implement', failedAttempts: 1 }, catalog, { providers: ['claude', 'ollama'] });
  assert.equal(escalated?.provider, 'claude');
  assert.match(escalated?.reasons.join('\n') ?? '', /quality gate failed: escalated to a cloud model/);
  const held = selectModel({ kind: 'implement', failedAttempts: 1, sensitive: true }, catalog, { providers: ['claude', 'ollama'] });
  assert.equal(held?.provider, 'ollama', 'a sensitive item escalates only among local models');
});

test('local entries carry cost 0, a privacy class and a tier from the parameter count', () => {
  assert.deepEqual(local.map((m) => [m.provider, m.model, m.tier, m.relativeCost, m.privacy, m.contextTokens]), [
    ['ollama', 'llama3.2:3b', 'light', 0, 'local', 131_072],
    ['ollama', 'qwen3:32b', 'heavy', 0, 'local', 40_960],
  ]);
  assert.equal(localTier('x', '7B'), 'standard');
  assert.equal(localTier('llama3.2:1b'), 'light');
  assert.equal(localTier('unknown'), 'standard');
  // A model with no published window is assumed small, so the screen warns instead of trusting it.
  assert.equal(localCatalog([{ name: 'mystery:7b' }])[0]!.contextTokens, 8_192);
});

test('the project and one work item can be marked sensitive, and the marker is recorded', () => {
  const dir = mkdtempSync(join(tmpdir(), 'crew-sensitive-'));
  try {
    assert.equal(projectSensitive(dir), false, 'a project without a standards kit is not sensitive');
    const o = { ...defaultOptions('demo'), sensitive: true };
    saveOptions(dir, o);
    assert.equal(projectSensitive(dir), true);

    const store = new WorkStore(dir);
    const item = addItem(store, { session: 's1', agent: 'test' }, { title: 'Private billing work' });
    const marked = markSensitive(store, { session: 's1', agent: 'test' }, item.id);
    assert.equal(marked.sensitive, true);
    assert.equal(store.load().items[item.id]!.sensitive, true);
    assert.equal(store.journal(5).some((e) => e.kind === 'sensitive' && e.item === item.id), true);
    markSensitive(store, { session: 's1', agent: 'test' }, item.id, false);
    assert.equal(store.load().items[item.id]!.sensitive, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a model smaller than the work usually reads is not chosen, unless nothing else may run it', () => {
  // qwen3:32b is a heavy local model at no cost, but holds 40,960 tokens; planning usually reads about 60,000.
  const plan = selectModel({ kind: 'plan' }, catalog, { providers: ['claude', 'ollama'] });
  assert.deepEqual([plan?.provider, plan?.model], ['claude', 'opus'], 'the cheaper local model cannot hold the work');
  const measured = selectModel({ kind: 'plan', contextTokens: 30_000 }, catalog, { providers: ['claude', 'ollama'] });
  assert.equal(measured?.model, 'qwen3:32b', 'a measured need that fits keeps the free local model');
  // Sensitive work may not leave the machine, so the small local model is used and the decision says so.
  const sensitive = selectModel({ kind: 'plan', sensitive: true }, catalog, { providers: ['claude', 'ollama'] });
  assert.equal(sensitive?.model, 'qwen3:32b');
  assert.match(sensitive?.reasons.join('\n') ?? '', /no model here holds the ~60,000 tokens plan work usually reads; qwen3:32b may run short/);
  // A measured need nothing holds is still refused.
  const route = routeModel({ kind: 'plan', sensitive: true, contextTokens: 100_000 }, catalog, { providers: ['claude', 'ollama'] });
  assert.ok('refused' in route);
  // A model a person names is kept, with the shortfall in its reasons.
  const named = selectModel({ kind: 'plan' }, catalog, { providers: ['claude', 'ollama'] }, { model: 'ollama/qwen3:32b', source: 'run-flag' });
  assert.equal(named?.model, 'qwen3:32b');
  assert.match(named?.reasons.join('\n') ?? '', /qwen3:32b holds 40,960 tokens, below the ~60,000 this work needs/);
});
