/**
 * Which free models the fallback may use. A free model is trusted when it is on a list that names where it is hosted
 * and the page that says so; the filter is `eu-us` (only a trusted model, hosted in the EU or the US) or `all` (any
 * free model, with its origin shown). Nothing is trusted by guess: a model with no entry has an unknown origin, and the
 * `eu-us` filter refuses it. The list shipped with the product is reviewed by the owner and starts empty; a person adds
 * their own entries in their settings.
 */

export const HOSTING = ['eu', 'us'] as const;
export type Hosting = (typeof HOSTING)[number];
export const FILTERS = ['eu-us', 'all'] as const;
export type FreeFilter = (typeof FILTERS)[number];
export const DEFAULT_FILTER: FreeFilter = 'eu-us';

export interface TrustedModel {
  provider: string;
  model: string;
  hosting: Hosting;
  /** The page that says where the model is hosted. An entry without one is refused. */
  source: string;
  /** The date a person last checked the source, YYYY-MM-DD. */
  reviewed: string;
}

/**
 * The entries the product ships with. Each needs a source page and a review date, and the owner reviews every change to
 * this list. None are shipped yet: **missing** until the owner has checked a source for each model.
 */
export const PINNED_FREE_MODELS: readonly TrustedModel[] = [];

export const key = (provider: string, model: string): string => `${provider.toLowerCase()}:${model.toLowerCase()}`;

/** An entry is valid only with a known hosting, an https source and a real review date. */
export function checkEntry(e: Partial<TrustedModel>): string | undefined {
  if (!e.provider?.trim() || !e.model?.trim()) return 'an entry names a provider and a model';
  if (!(HOSTING as readonly string[]).includes(String(e.hosting))) return `hosting is ${HOSTING.join(' or ')}; a model hosted elsewhere is not trusted`;
  if (!/^https:\/\/\S+$/.test(e.source ?? '')) return 'source is the https page that says where the model is hosted';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.reviewed ?? '') || Number.isNaN(Date.parse(e.reviewed!))) return 'reviewed is the date the source was checked, YYYY-MM-DD';
  return undefined;
}

export interface FreeVerdict { allowed: boolean; origin: string; reason: string }

/** Whether a free model may be used under a filter, and how to show where it comes from. */
export function judgeFree(provider: string, model: string, filter: FreeFilter, own: readonly TrustedModel[] = []): FreeVerdict {
  const found = [...own, ...PINNED_FREE_MODELS].find((e) => key(e.provider, e.model) === key(provider, model) && !checkEntry(e));
  const origin = found ? `hosted in the ${found.hosting === 'eu' ? 'EU' : 'US'}` : 'origin unknown';
  if (filter === 'all') return { allowed: true, origin, reason: 'every free model is allowed' };
  return found
    ? { allowed: true, origin, reason: `trusted: ${found.source}, checked ${found.reviewed}` }
    : { allowed: false, origin, reason: 'not on the trusted list, and the filter allows only models hosted in the EU or the US' };
}

/** The free models of a candidate list that the filter lets through, in their order, each with its origin. */
export function allowedFree<T extends { provider: string; model: string }>(candidates: readonly T[], filter: FreeFilter, own: readonly TrustedModel[] = []): { entry: T; verdict: FreeVerdict }[] {
  return candidates.map((entry) => ({ entry, verdict: judgeFree(entry.provider, entry.model, filter, own) })).filter((x) => x.verdict.allowed);
}
