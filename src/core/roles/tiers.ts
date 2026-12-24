/**
 * A role's model tier (small, medium, large) is the same tier of whichever provider's account runs it: small is the
 * catalog's light tier, medium its standard tier, large its heavy tier (owner's answer, 2026-12-13). No role names a
 * fixed model, so editing the model catalog (`models.json`) changes the model every role of that tier uses there.
 */
import { ROLE_TIERS, type Tier } from '../routing/kinds.ts';
import type { ModelEntry } from '../routing/router.ts';
import type { MODELS } from './pack.ts';

export type RoleTier = (typeof MODELS)[number];

export interface TierModel { provider: string; tier: Tier; model?: string }

/**
 * The model a role of this tier uses on each provider: the cheapest catalog entry of the matching tier, ties broken by
 * name as the router breaks them. A provider with no model of that tier is listed without one rather than given a
 * model of another tier, so the gap is visible. Providers come in catalog order, or as given.
 */
export function modelsForTier(tier: RoleTier, catalog: readonly ModelEntry[], providers?: readonly string[]): TierModel[] {
  const want = ROLE_TIERS[tier];
  const names = providers ?? [...new Set(catalog.map((m) => m.provider))];
  return names.map((provider) => {
    const [best] = catalog
      .filter((m) => m.provider === provider && m.tier === want)
      .sort((a, b) => a.relativeCost - b.relativeCost || a.model.localeCompare(b.model));
    return best ? { provider, tier: want, model: best.model } : { provider, tier: want };
  });
}

/** One line for a person: which model the tier means on each provider. */
export function describeTier(tier: RoleTier, catalog: readonly ModelEntry[]): string {
  const rows = modelsForTier(tier, catalog);
  const each = rows.map((r) => `${r.provider} ${r.model ?? `has no ${r.tier} model`}`);
  return `model ${tier} (the ${ROLE_TIERS[tier]} tier of the provider that runs it${each.length ? `: ${each.join(', ')}` : '; the model catalog is empty'})`;
}
