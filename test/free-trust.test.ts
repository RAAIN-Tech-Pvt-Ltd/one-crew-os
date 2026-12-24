// The free-model trust filter: nothing is trusted by guess, every entry names its source, and the filter is enforced.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowedFree, checkEntry, judgeFree, PINNED_FREE_MODELS, type TrustedModel } from '../src/core/routing/trust.ts';

const mine: TrustedModel = { provider: 'opencode', model: 'Free-One', hosting: 'eu', source: 'https://example.test/models/free-one', reviewed: '2026-12-01' };

test('the shipped list holds only entries that pass their own check, and says nothing is trusted when it is empty', () => {
  for (const e of PINNED_FREE_MODELS) assert.equal(checkEntry(e), undefined, `${e.provider}:${e.model}`);
  assert.equal(judgeFree('opencode', 'anything', 'eu-us').allowed, PINNED_FREE_MODELS.some((e) => e.model === 'anything'));
});

test('an entry needs a known hosting, an https source and a real review date', () => {
  assert.equal(checkEntry(mine), undefined);
  assert.match(checkEntry({ ...mine, hosting: 'asia' as never })!, /hosting is eu or us/);
  assert.match(checkEntry({ ...mine, source: 'http://example.test' })!, /https page/);
  assert.match(checkEntry({ ...mine, source: '' })!, /https page/);
  assert.match(checkEntry({ ...mine, reviewed: 'yesterday' })!, /YYYY-MM-DD/);
  assert.match(checkEntry({ ...mine, reviewed: '2026-13-45' })!, /YYYY-MM-DD/);
  assert.match(checkEntry({ ...mine, model: '' })!, /provider and a model/);
});

test('the eu-us filter refuses a model with no entry, and one with a broken entry; all allows both and says the origin is unknown', () => {
  assert.deepEqual(judgeFree('opencode', 'stranger', 'eu-us'), { allowed: false, origin: 'origin unknown', reason: 'not on the trusted list, and the filter allows only models hosted in the EU or the US' });
  const broken = { ...mine, source: 'not a page' };
  assert.equal(judgeFree('opencode', 'Free-One', 'eu-us', [broken]).allowed, false, 'a broken entry trusts nothing');
  const all = judgeFree('opencode', 'stranger', 'all');
  assert.deepEqual([all.allowed, all.origin], [true, 'origin unknown']);
});

test('a trusted entry is matched without regard to case and shows where it is hosted and when it was checked', () => {
  const v = judgeFree('OpenCode', 'free-one', 'eu-us', [mine]);
  assert.equal(v.allowed, true);
  assert.equal(v.origin, 'hosted in the EU');
  assert.match(v.reason, /example\.test\/models\/free-one, checked 2026-12-01/);
  assert.equal(judgeFree('opencode', 'free-one', 'all', [mine]).origin, 'hosted in the EU', 'the origin is shown under all too');
});

test('the filter keeps the candidates it allows, in their order, each with its origin', () => {
  const candidates = [{ provider: 'opencode', model: 'stranger' }, { provider: 'opencode', model: 'free-one' }];
  assert.deepEqual(allowedFree(candidates, 'eu-us', [mine]).map((x) => x.entry.model), ['free-one']);
  assert.deepEqual(allowedFree(candidates, 'all', [mine]).map((x) => [x.entry.model, x.verdict.origin]), [['stranger', 'origin unknown'], ['free-one', 'hosted in the EU']]);
});

test('usage free-models shows the filter and both lists, saves what you trust, and refuses an entry with no source', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { runAgentOps } = await import('../src/core/agentops/cli.ts');
  const { AgentOpsStore } = await import('../src/core/agentops/store.ts');
  const store = new AgentOpsStore(join(mkdtempSync(join(tmpdir(), 'crew-free-')), 'ops'));
  const out: string[] = [];
  const io = { out: (t: string) => out.push(t), err: (t: string) => out.push(t), store, now: () => Date.UTC(2026, 11, 12), machine: 'box', has: async () => false };
  const say = async (...a: string[]): Promise<number> => { out.length = 0; return runAgentOps(['usage', 'free-models', ...a], false, io); };
  assert.equal(await say(), 0);
  assert.match(out.join('\n'), /Free-model filter: eu-us[\s\S]*Shipped trusted list: empty[\s\S]*Your trusted list: empty/);
  assert.equal(await say('--trust', 'opencode:free-one', '--hosting', 'eu'), 2, 'no source, no trust');
  assert.match(out.join('\n'), /source is the https page/);
  assert.equal(await say('--trust', 'opencode:free-one', '--hosting', 'eu', '--source', 'https://example.test/m'), 0);
  assert.match(out.join('\n'), /opencode:free-one \(eu, https:\/\/example\.test\/m, checked 2026-12-12\)/);
  assert.equal(store.settings().freeModels?.trusted.length, 1, 'it is saved');
  assert.equal(await say('--filter', 'all'), 0);
  assert.match(out.join('\n'), /Free-model filter: all/);
  assert.equal(await say('--filter', 'nowhere'), 2);
  assert.equal(await say('--untrust', 'opencode:never-added'), 2);
  assert.equal(await say('--untrust', 'opencode:free-one'), 0);
  assert.equal(store.settings().freeModels?.trusted.length, 0);
});
