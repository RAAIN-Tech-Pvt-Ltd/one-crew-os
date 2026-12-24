/** One list of kinds: phases, stages and role sizes come from it, and a setting for a phase reaches every kind in it (#374, #375). */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { choiceFor, preferred, presetPolicy, savePersonalPolicy, type PolicyKey } from '../src/core/routing/policy.ts';
import { KINDS, kindOfPhase, PHASES, phaseOf, ROLE_TIERS, STAGES, TASK_KINDS, TIER_ORDER, isKind } from '../src/core/routing/kinds.ts';
import { MODELS } from '../src/core/roles/pack.ts';
import { selectModel, DEFAULT_CATALOG } from '../src/core/routing/router.ts';

test('every kind has a phase, a size and a context, and every phase and stage is reached from a kind', () => {
  for (const kind of TASK_KINDS) {
    assert.ok(phaseOf(kind) in PHASES, kind);
    assert.ok(TIER_ORDER.includes(KINDS[kind].tier), kind);
    assert.equal(selectModel({ kind }, DEFAULT_CATALOG, { providers: ['claude'] })?.tier, KINDS[kind].tier, `${kind} starts at its own size`);
  }
  for (const phase of Object.keys(PHASES) as (keyof typeof PHASES)[]) assert.ok(isKind(kindOfPhase(phase)), phase);
  for (const phase of Object.keys(PHASES).filter((p) => p !== 'session')) assert.ok(TASK_KINDS.some((k) => phaseOf(k) === phase), phase);
  assert.ok(STAGES.every(isKind));
  assert.deepEqual(Object.keys(ROLE_TIERS), [...MODELS]);
});

/** What each preset gives Claude Code, by name: a phase's setting is the same model whether it is written as a name or as a size. */
const PRESET_MODELS: Record<string, Record<string, string>> = {
  balanced: { plan: 'opus:high', review: 'opus:medium', implement: 'sonnet:medium', fix: 'sonnet:medium', research: 'sonnet:medium', docs: 'haiku:low', session: 'opusplan' },
  quality: { plan: 'opus:high', review: 'opus:high', implement: 'opus:medium', fix: 'opus:high', research: 'opus:medium', docs: 'sonnet:low', session: 'opus' },
  saver: { plan: 'sonnet:high', review: 'sonnet:medium', implement: 'sonnet:low', fix: 'sonnet:medium', research: 'sonnet:low', docs: 'haiku:low', session: 'sonnet' },
};

test('every preset resolves to its model for each phase, for you and for a project, and a kind with no list follows its phase', () => {
  for (const [name, want] of Object.entries(PRESET_MODELS)) {
    for (const policy of [presetPolicy([{ preset: name }]), presetPolicy([{ provider: 'claude', preset: name }]), Object.fromEntries(Object.entries(want).map(([k, v]) => [k, [`claude:${v}`]]))]) {
      const home = mkdtempSync(join(tmpdir(), 'kinds-'));
      const project = mkdtempSync(join(tmpdir(), 'kinds-p-'));
      mkdirSync(join(project, '.onecrew'));
      savePersonalPolicy(home, policy);
      writeFileSync(join(project, '.onecrew', 'standards.json'), JSON.stringify({ version: 1, models: policy }));
      const show = (key: PolicyKey, h: string, from: string | null) => { const c = choiceFor(key, 'claude', h, from, DEFAULT_CATALOG); return c && [c.model, c.effort].filter(Boolean).join(':'); };
      for (const [key, model] of Object.entries(want)) {
        assert.equal(show(key as PolicyKey, home, null), model, `${name} ${key}, yours`);
        assert.equal(show(key as PolicyKey, project, project), model, `${name} ${key}, the project's`);
      }
      assert.equal(show('refactor', home, null), want.implement);
      assert.equal(show('test', home, null), want.implement);
      assert.equal(show('trivial', home, null), want.docs);
    }
  }
});

test('a list of its own wins over the one of its phase, and yours over the project’s', () => {
  const home = mkdtempSync(join(tmpdir(), 'kinds-'));
  savePersonalPolicy(home, { implement: ['claude:sonnet'], test: ['claude:haiku', 'not a route!'] });
  assert.deepEqual(preferred('test', home, null), { routes: [{ provider: 'claude', model: 'haiku' }], source: 'yours', key: 'test' });
  assert.equal(preferred('refactor', home, null)?.key, 'implement');
  assert.equal(preferred('plan', home, null), undefined);
});
