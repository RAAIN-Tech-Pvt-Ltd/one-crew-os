/**
 * Automatic model selection for a piece of agent work.
 *
 * Deterministic and explainable: the task is described by measured signals, mapped to a tier (light, standard,
 * heavy), then to the cheapest eligible model of that tier on an account with capacity. Anything a person sets
 * overrides it, in this order: a run flag, the work item, the profile, then automatic. Every decision records its
 * reasons so it can be audited and, later, tuned against outcomes. Escalation is driven by failed quality gates, not
 * by the model's own opinion of itself.
 */
import { loadOptions } from '../standards/options.ts';
import { KINDS, TIER_ORDER, type TaskKind, type Tier } from './kinds.ts';

export type Effort = 'low' | 'medium' | 'high';

export interface TaskSignals {
  kind: TaskKind;
  /** Files the work is expected to touch; unknown is 0. */
  fileCount?: number;
  /** Tokens of context the work must read; unknown is 0. */
  contextTokens?: number;
  /** Touches auth, money, migrations, deletes data, public API, or a protected path. */
  highRisk?: boolean;
  /** The goal leaves room for interpretation (no acceptance criteria). */
  ambiguous?: boolean;
  /** Failed quality-gate attempts so far for this work. */
  failedAttempts?: number;
  /** Percent of the chosen account's session window already used. */
  windowUsedPercent?: number;
  /**
   * The project or work item may not leave this machine. Every candidate that is not local is refused, even an
   * explicit override, and a failed gate escalates only to a stronger local model.
   */
  sensitive?: boolean;
}

export interface ModelEntry {
  provider: string;
  /** The alias the provider CLI accepts for this model. */
  model: string;
  tier: Tier;
  /** Relative cost per task at this tier; only the ordering matters. A local model is 0. */
  relativeCost: number;
  contextTokens: number;
  /** The provider's page that names this model; every built-in entry has one. */
  source?: string;
  /** Task kinds this model is a poor default for. */
  avoid?: TaskKind[];
  /** Served on this machine, so it needs no account and its work does not leave the computer. */
  local?: boolean;
  /** Where the inference happens. Absent means cloud, as every built-in entry was before local models existed. */
  privacy?: 'local' | 'cloud';
}

export interface Override {
  /** `provider/model` or just `model`. */
  model: string;
  source: 'run-flag' | 'work-item' | 'profile';
}

export interface Decision {
  provider: string;
  model: string;
  tier: Tier;
  effort: Effort;
  overridden?: Override['source'];
  /** Where the inference happens, for the audit: a sensitive item is always `local`. */
  privacy?: 'local' | 'cloud';
  reasons: string[];
  /** Other eligible models, cheapest first, for the audit and the picker. */
  alternatives: string[];
}

/** A decision or the reason there is none: the audit needs both, and "no model fits" is not an answer. */
export type Route =
  | { decision: Decision; reasons: string[] }
  | { refused: string; reasons: string[] };

/** The context the work must fit: what the caller measured, or the usual need of its kind. */
export const contextNeed = (s: TaskSignals): number => s.contextTokens ?? KINDS[s.kind].context;

const ORDER = TIER_ORDER;
const up = (t: Tier, n = 1): Tier => ORDER[Math.min(ORDER.length - 1, ORDER.indexOf(t) + n)]!;
const down = (t: Tier): Tier => ORDER[Math.max(0, ORDER.indexOf(t) - 1)]!;

/** The tier and effort the signals call for, with the reason for each step. */
export function classify(s: TaskSignals): { tier: Tier; effort: Effort; reasons: string[] } {
  const reasons: string[] = [`${s.kind} starts at ${KINDS[s.kind].tier}`];
  let tier: Tier = KINDS[s.kind].tier;
  let effort: Effort = tier === 'light' ? 'low' : tier === 'standard' ? 'medium' : 'high';
  if (s.highRisk) { tier = up(tier); effort = 'high'; reasons.push('high-risk area: one tier up, high effort'); }
  if ((s.fileCount ?? 0) >= 12) { tier = up(tier); reasons.push(`touches ${s.fileCount} files: one tier up`); }
  if ((s.contextTokens ?? 0) >= 150_000) { tier = up(tier); reasons.push('large context: one tier up'); }
  if (s.ambiguous && tier !== 'heavy') { tier = up(tier); reasons.push('ambiguous goal: one tier up'); }
  const failed = s.failedAttempts ?? 0;
  if (failed > 0) { tier = up(tier, Math.min(failed, 2)); effort = 'high'; reasons.push(`${failed} failed gate attempt(s): escalated`); }
  if (failed === 0 && !s.highRisk && !s.ambiguous && s.kind !== 'plan' && s.fileCount !== undefined && s.fileCount <= 2 && (s.contextTokens ?? 0) < 20_000 && tier === 'standard') {
    tier = down(tier);
    reasons.push('small, clear, low-risk change: one tier down');
  }
  if ((s.windowUsedPercent ?? 0) >= 85 && failed === 0 && !s.highRisk && !s.ambiguous && tier !== 'light') {
    tier = down(tier);
    reasons.push(`session window ${Math.round(s.windowUsedPercent!)}% used: one tier down to finish inside it`);
  }
  return { tier, effort, reasons };
}

/**
 * Picks the model, or says why none may be used. A sensitive item may use only local models; a failed gate escalates
 * to a cloud model unless the item is sensitive; light work prefers a local model when one answers, because it needs
 * no account and costs nothing. An override still has to pass the privacy rule.
 */
export function routeModel(
  signals: TaskSignals,
  catalog: ModelEntry[],
  available: { providers: string[] },
  override?: Override,
): Route {
  const known = catalog.filter((m) => available.providers.includes(m.provider));
  const { tier, effort, reasons } = classify(signals);
  const sensitive = signals.sensitive === true;
  const failed = (signals.failedAttempts ?? 0) > 0;
  const need = contextNeed(signals);
  let pool = known;
  if (sensitive) {
    pool = known.filter((m) => m.local);
    reasons.push('work is marked sensitive: only a model on this machine may be used');
    if (pool.length === 0) return { refused: 'no local model is available and this work may not leave this machine', reasons };
  } else if (failed) {
    // A stronger model, not a smaller one: a local model that just failed a gate is not the escalation.
    const cloud = pool.filter((m) => !m.local);
    if (cloud.length) { pool = cloud; reasons.push('a quality gate failed: escalated to a cloud model'); }
  }

  if (override) {
    const [maybeProvider, ...rest] = override.model.split('/');
    // The prefix is a provider only when it names one that can run here; otherwise the whole string is the model's own
    // name, which may itself contain a slash.
    const provider = rest.length && available.providers.includes(maybeProvider!) ? maybeProvider : undefined;
    const wanted = provider ? rest.join('/') : override.model;
    const hit = pool.find((m) => m.model === wanted && (!provider || m.provider === provider));
    if (hit) {
      // A named model is the person's choice and is kept, but the decision says when it cannot hold the work.
      if (hit.contextTokens < need) reasons.push(`${hit.model} holds ${hit.contextTokens.toLocaleString('en-US')} tokens, below the ~${need.toLocaleString('en-US')} this work needs`);
      return {
        decision: { provider: hit.provider, model: hit.model, tier: hit.tier, effort, overridden: override.source, privacy: hit.local ? 'local' : 'cloud', reasons: [`set by ${override.source}: ${override.model}`, ...reasons], alternatives: [] },
        reasons,
      };
    }
    const blocked = known.find((m) => m.model === wanted && (!provider || m.provider === provider));
    reasons.unshift(blocked && sensitive
      ? `override ${override.model} is not on this machine, so it is refused for sensitive work; choosing a local model`
      : `override ${override.model} is not available here; choosing automatically`);
  }

  const localFirst = tier === 'light' && !sensitive && !failed;
  const pick = (min: number): Route | null => {
    for (let t = ORDER.indexOf(tier); t < ORDER.length; t++) {
      const level = ORDER[t]!;
      const fit = pool
        .filter((m) => m.tier === level && !m.avoid?.includes(signals.kind) && m.contextTokens >= min)
        .sort((a, b) =>
          (localFirst ? Number(Boolean(b.local)) - Number(Boolean(a.local)) : 0) ||
          a.relativeCost - b.relativeCost ||
          a.model.localeCompare(b.model));
      if (fit.length === 0) continue;
      const [chosen, ...others] = fit;
      if (level !== tier) reasons.push(`no ${tier} model fits; using ${level}`);
      if (chosen!.local) reasons.push(`kept on this machine: ${chosen!.model} needs no account and the work does not leave the computer`);
      return {
        decision: {
          provider: chosen!.provider,
          model: chosen!.model,
          tier: level,
          effort,
          privacy: chosen!.local ? 'local' : 'cloud',
          reasons,
          alternatives: others.map((m) => `${m.provider}/${m.model}`),
        },
        reasons,
      };
    }
    return null;
  };
  const fits = pick(need);
  if (fits) return fits;
  // The need was only assumed: rather than refuse, use what the pool has and say it may not hold the work.
  if (signals.contextTokens === undefined) {
    const smaller = pick(0);
    if (smaller && 'decision' in smaller) {
      reasons.push(`no model here holds the ~${need.toLocaleString('en-US')} tokens ${signals.kind} work usually reads; ${smaller.decision.model} may run short`);
      return smaller;
    }
  }
  return { refused: sensitive ? 'no local model holds the context this work needs' : 'no model in the catalog fits this work', reasons };
}

/** The same choice as `routeModel`, or undefined when none may be used. */
export function selectModel(
  signals: TaskSignals,
  catalog: ModelEntry[],
  available: { providers: string[] },
  override?: Override,
): Decision | undefined {
  const route = routeModel(signals, catalog, available, override);
  return 'decision' in route ? route.decision : undefined;
}

/** The tier a local model gets from its parameter count; unknown is standard rather than a guess in either direction. */
export function localTier(name: string, parameterSize?: string | null): Tier {
  const text = `${parameterSize ?? ''} ${name}`;
  const size = /(\d+(?:\.\d+)?)\s*[bB]\b/.exec(text);
  if (!size) return 'standard';
  const billions = Number(size[1]);
  return billions <= 4 ? 'light' : billions <= 9 ? 'standard' : 'heavy';
}

export interface LocalModel {
  name: string;
  parameterSize?: string | null;
  /** Measured or published; absent asks the published table in `agents/local-endpoint.ts`. */
  contextTokens?: number | null;
}

/**
 * Catalog entries for the models a local server holds. Provider `ollama`, relative cost 0, and the context window
 * from the measurement when given, else the published family value, else a low assumption that makes the screen warn.
 */
export function localCatalog(models: LocalModel[], context?: (name: string) => number | null): ModelEntry[] {
  return models.map((m) => ({
    provider: 'ollama',
    model: m.name,
    tier: localTier(m.name, m.parameterSize),
    relativeCost: 0,
    contextTokens: m.contextTokens ?? context?.(m.name) ?? 8_192,
    local: true,
    privacy: 'local',
    source: 'http://127.0.0.1:11434',
  }));
}

/** The project's `.onecrew` setting that keeps its work on this machine. Anything unreadable is not sensitive. */
export function projectSensitive(root: string | null): boolean {
  if (!root) return false;
  try {
    return (loadOptions(root) as { sensitive?: boolean } | null)?.sensitive === true;
  } catch {
    return false;
  }
}

/**
 * A starting catalog. Aliases are what each provider CLI accepts today and are expected to change: treat this as
 * data to edit in `.onecrew/models.json`, not as a statement about any model's quality.
 */
const CLAUDE = 'https://code.claude.com/docs/en/model-config';
const CODEX = 'https://learn.chatgpt.com/docs/models';
const GEMINI = 'https://geminicli.com/docs/cli/cli-reference/';

// Names read on 2026-12-04. Where a page states no context size, 200,000 is an assumption on the low side. The cost
// numbers only order the choice: when several providers have room, Claude stays first, as before.
export const DEFAULT_CATALOG: ModelEntry[] = [
  { provider: 'claude', model: 'haiku', tier: 'light', relativeCost: 1, contextTokens: 200_000, source: CLAUDE },
  { provider: 'claude', model: 'sonnet', tier: 'standard', relativeCost: 3, contextTokens: 200_000, source: CLAUDE },
  { provider: 'claude', model: 'opus', tier: 'heavy', relativeCost: 8, contextTokens: 200_000, source: CLAUDE },
  { provider: 'codex', model: 'gpt-6-luna', tier: 'light', relativeCost: 1.1, contextTokens: 200_000, source: CODEX },
  { provider: 'codex', model: 'gpt-6.2-sol', tier: 'standard', relativeCost: 3.1, contextTokens: 500_000, source: CODEX },
  { provider: 'codex', model: 'gpt-6.2-astra', tier: 'heavy', relativeCost: 8.1, contextTokens: 272_000, source: CODEX },
  { provider: 'gemini', model: 'flash-lite', tier: 'light', relativeCost: 1.2, contextTokens: 200_000, source: GEMINI },
  { provider: 'gemini', model: 'flash', tier: 'standard', relativeCost: 3.2, contextTokens: 200_000, source: GEMINI },
  { provider: 'gemini', model: 'pro', tier: 'heavy', relativeCost: 8.2, contextTokens: 200_000, source: GEMINI },
];
