import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { roleCommand } from '../src/core/roles/cli.ts';
import { describeTier, modelsForTier } from '../src/core/roles/tiers.ts';
import { ROLE_TIERS } from '../src/core/routing/kinds.ts';
import { DEFAULT_CATALOG, type ModelEntry } from '../src/core/routing/router.ts';

test('small, medium and large are the light, standard and heavy model of each provider in the shipped catalog', () => {
  assert.deepEqual(ROLE_TIERS, { small: 'light', medium: 'standard', large: 'heavy' });
  const pick = (tier: 'small' | 'medium' | 'large'): string[] => modelsForTier(tier, DEFAULT_CATALOG).map((r) => `${r.provider}/${r.model}`);
  assert.deepEqual(pick('small'), ['claude/haiku', 'codex/gpt-6-luna', 'gemini/flash-lite']);
  assert.deepEqual(pick('medium'), ['claude/sonnet', 'codex/gpt-6.2-sol', 'gemini/flash']);
  assert.deepEqual(pick('large'), ['claude/opus', 'codex/gpt-6.2-astra', 'gemini/pro']);
});

test('the tier follows the edited catalog: the cheapest model of the tier wins, and a missing tier is shown, not filled from another', () => {
  const catalog: ModelEntry[] = [
    { provider: 'claude', model: 'sonnet', tier: 'standard', relativeCost: 3, contextTokens: 200_000 },
    { provider: 'claude', model: 'sonnet-lite', tier: 'standard', relativeCost: 2, contextTokens: 200_000 },
    { provider: 'claude', model: 'opus', tier: 'heavy', relativeCost: 8, contextTokens: 200_000 },
    { provider: 'ollama', model: 'qwen3:8b', tier: 'standard', relativeCost: 0, contextTokens: 32_000, local: true },
  ];
  assert.deepEqual(modelsForTier('medium', catalog), [
    { provider: 'claude', tier: 'standard', model: 'sonnet-lite' },
    { provider: 'ollama', tier: 'standard', model: 'qwen3:8b' },
  ]);
  assert.deepEqual(modelsForTier('large', catalog, ['ollama']), [{ provider: 'ollama', tier: 'heavy' }]);
  assert.equal(describeTier('small', catalog), 'model small (the light tier of the provider that runs it: claude has no light model, ollama has no light model)');
  assert.equal(describeTier('small', []), 'model small (the light tier of the provider that runs it; the model catalog is empty)');
});

const PACK = `---
name: tier-role
title: Tier role
description: A role used by the tests to check which model its tier means.
sources: [repository]
outputs: [inbox]
autonomy:
  inbox: act
budget:
  run: 0.5
  month: 10
model: large
runner: agent
---
Look for the planted problem.
`;

test('role show and an agent role run say which model the tier means on each provider', async () => {
  const root = mkdtempSync(join(tmpdir(), 'crew-tier-root-'));
  const home = mkdtempSync(join(tmpdir(), 'crew-tier-home-'));
  mkdirSync(join(root, '.onecrew', 'roles', 'tier-role'), { recursive: true });
  writeFileSync(join(root, '.onecrew', 'roles', 'tier-role', 'SKILL.md'), PACK);
  const say = async (args: string[], catalog: () => ModelEntry[]): Promise<{ code: number; text: string }> => {
    const lines: string[] = [];
    const code = await roleCommand(args, root, (t) => lines.push(t), { home, catalog });
    return { code, text: lines.join('\n') };
  };
  const shown = await say(['show', 'tier-role'], () => DEFAULT_CATALOG);
  assert.equal(shown.code, 0);
  assert.match(shown.text, /model large \(the heavy tier of the provider that runs it: claude opus, codex gpt-6\.2-astra, gemini pro\)/);
  const broken = await say(['show', 'tier-role'], () => { throw new Error('models.json is not valid JSON: x'); });
  assert.equal(broken.code, 0, 'the rest of the role is still shown');
  assert.match(broken.text, /model large \(the model catalog cannot be read: models\.json is not valid JSON: x\)/);
});
