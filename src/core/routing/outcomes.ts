/**
 * What each model did on each kind of work, from the run records onecrew wrote itself, and a suggestion when a cheaper
 * tier has already earned it. Relative cost only: no prices. A suggestion is a sentence for a person; nothing is changed.
 */
import { TIER_ORDER, type Tier } from './kinds.ts';
import type { ModelEntry } from './router.ts';

export interface Run {
  at: number;
  action?: string;
  kind?: string;
  phase?: string;
  model?: string;
  tier?: string;
  outcome?: string;
  gateFailures?: number;
  /** Continuations onto another account mid-run; a run that moved is not clean evidence for its tier. */
  hops?: number;
  ms?: number;
}

export interface OutcomeRow {
  kind: string;
  /** The agent the model belongs to; absent when the catalog does not list it. */
  provider?: string;
  model: string;
  tier: string;
  runs: number;
  /** Finished with no failed check and no move to another account. */
  clean: number;
  retried: number;
  failed: number;
  /** Clean runs over runs; null when nothing ran. */
  passRate: number | null;
  /** Relative cost per run from the catalog; null when the model is not in the catalog. */
  relativeCost: number | null;
  medianSeconds: number | null;
}

/** Runs on a cheaper tier that must have passed cleanly before it is suggested. */
export const MIN_PASSING_RUNS = 10;

export function outcomeRows(runs: Run[], catalog: ModelEntry[], now: number, days: number): OutcomeRow[] {
  const since = now - days * 86_400_000;
  const groups = new Map<string, Run[]>();
  for (const r of runs) {
    if (r.action !== 'run' || r.at < since || !r.model) continue;
    const key = `${r.kind ?? r.phase ?? 'unknown'}\u0000${r.model}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const rows: OutcomeRow[] = [];
  for (const [key, list] of groups) {
    const [kind, model] = key.split('\u0000') as [string, string];
    const clean = list.filter((r) => r.outcome === 'done' && !r.gateFailures && !r.hops).length;
    const times = list.filter((r) => r.outcome === 'done' && r.ms).map((r) => r.ms!).sort((a, b) => a - b);
    const entry = catalog.find((m) => m.model === model);
    rows.push({
      kind, ...(entry ? { provider: entry.provider } : {}), model, tier: entry?.tier ?? list.find((r) => r.tier)?.tier ?? 'unknown', runs: list.length, clean,
      retried: list.filter((r) => r.gateFailures).length, failed: list.filter((r) => r.outcome === 'failed').length,
      passRate: list.length ? clean / list.length : null, relativeCost: entry?.relativeCost ?? null,
      medianSeconds: times.length ? Math.round(times[Math.floor(times.length / 2)]! / 1000) : null,
    });
  }
  return rows.sort((a, b) => a.kind.localeCompare(b.kind) || a.model.localeCompare(b.model));
}

/** For each kind: if work is mostly run on a dearer tier, and a cheaper tier has MIN_PASSING_RUNS clean runs, say so. */
export function suggestions(rows: OutcomeRow[], min = MIN_PASSING_RUNS): string[] {
  const out: string[] = [];
  for (const kind of [...new Set(rows.map((r) => r.kind))]) {
    const of = rows.filter((r) => r.kind === kind && TIER_ORDER.includes(r.tier as Tier));
    if (!of.length) continue;
    const main = [...of].sort((a, b) => b.runs - a.runs)[0]!;
    const cheaper = of
      .filter((r) => TIER_ORDER.indexOf(r.tier as Tier) < TIER_ORDER.indexOf(main.tier as Tier) && r.clean >= min)
      .sort((a, b) => (a.relativeCost ?? 0) - (b.relativeCost ?? 0) || b.clean - a.clean)[0];
    if (cheaper) out.push(`${kind}: ${cheaper.model} (${cheaper.tier}) finished ${cheaper.clean} runs cleanly; most ${kind} work still runs on ${main.model} (${main.tier}). Consider: onecrew models prefer ${kind} ${cheaper.provider ? `${cheaper.provider}:` : ''}${cheaper.model}`);
  }
  return out;
}

export function renderOutcomes(rows: OutcomeRow[], sug: string[]): string {
  if (!rows.length) return 'No runs recorded in that time.';
  const pct = (n: number | null) => (n === null ? '-' : `${Math.round(n * 100)}%`);
  const lines = ['kind        model        tier      runs  clean  retried  failed  pass   cost   median'];
  for (const r of rows) lines.push(`${r.kind.padEnd(11)} ${r.model.padEnd(12)} ${r.tier.padEnd(9)} ${String(r.runs).padStart(4)}  ${String(r.clean).padStart(5)}  ${String(r.retried).padStart(7)}  ${String(r.failed).padStart(6)}  ${pct(r.passRate).padStart(4)}  ${(r.relativeCost === null ? '-' : String(r.relativeCost)).padStart(5)}  ${r.medianSeconds === null ? '-' : `${r.medianSeconds}s`}`);
  lines.push('', 'cost is relative (the catalog\'s ordering), not money. clean = finished with no failed check and no move to another account.');
  lines.push(...(sug.length ? ['', 'Suggestions (nothing was changed):', ...sug.map((s) => `  ${s}`)] : ['', `No suggestion: a cheaper tier needs ${MIN_PASSING_RUNS} clean runs first.`]));
  return lines.join('\n');
}
