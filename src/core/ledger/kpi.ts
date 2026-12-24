/**
 * What agent work actually did over a period, from onecrew's own records: how often runs finished, how often a check
 * had to send them back, what ran on which model, and what it cost where a cost is known. Nothing is estimated from
 * outside these records, and a figure with nothing behind it is shown as missing.
 */
import { totalTokens } from './record.ts';
import type { UsageRecord } from './record.ts';

export interface RunEntry {
  at: number;
  action?: string;
  phase?: string;
  provider?: string;
  model?: string;
  account?: string;
  outcome?: string;
  /** Moves to another account or session after a limit. */
  hops?: number;
  gateFailures?: number;
  ms?: number;
}

export interface Kpi {
  name: string;
  value: string;
  /** What the figure is made of, or why it is missing. */
  basis: string;
}

export interface KpiReport {
  days: number;
  runs: number;
  kpis: Kpi[];
  byPhase: { phase: string; runs: number; done: number; tokens: number; models: string }[];
}

const pct = (n: number, of: number): string => (of ? `${Math.round((n / of) * 100)}%` : 'missing');
const compact = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));

export function kpis(runs: RunEntry[], usage: UsageRecord[], now: number, days: number): KpiReport {
  const since = now - days * 86_400_000;
  const mine = runs.filter((r) => r.action === 'run' && r.at >= since);
  const used = usage.filter((u) => u.ts >= since);
  const done = mine.filter((r) => r.outcome === 'done');
  const firstTime = done.filter((r) => !r.gateFailures && !r.hops);
  const tokens = used.reduce((n, u) => n + totalTokens(u), 0);
  const read = used.reduce((n, u) => n + u.cacheReadTokens, 0);
  const input = used.reduce((n, u) => n + u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens, 0);
  const priced = used.filter((u) => u.costKind !== 'unknown' && u.costUsd !== undefined);
  const cost = priced.reduce((n, u) => n + (u.costUsd ?? 0), 0);
  const times = done.map((r) => r.ms ?? 0).filter(Boolean).sort((a, b) => a - b);
  const heavy = used.filter((u) => /opus|fable/i.test(u.model)).reduce((n, u) => n + totalTokens(u), 0);
  const list: Kpi[] = [
    { name: 'finished', value: pct(done.length, mine.length), basis: `${done.length} of ${mine.length} runs` },
    { name: 'finished first time', value: pct(firstTime.length, mine.length), basis: 'no failed check and no move after a limit' },
    { name: 'sent back by a check', value: pct(mine.filter((r) => r.gateFailures).length, mine.length), basis: 'runs with --verify where it failed at least once' },
    { name: 'stopped by a limit', value: String(mine.filter((r) => r.hops || r.outcome === 'queued').length), basis: 'moved to another account or queued for the reset' },
    { name: 'median time', value: times.length ? `${Math.round(times[Math.floor(times.length / 2)]! / 1000)}s` : 'missing', basis: 'finished runs' },
    { name: 'tokens', value: used.length ? compact(tokens) : 'missing', basis: `${used.length} usage records` },
    { name: 'on the strongest models', value: pct(heavy, tokens), basis: 'share of tokens; high for planning and review is expected' },
    { name: 'input read from cache', value: pct(read, input), basis: 'higher usually costs less' },
    { name: 'known cost', value: priced.length ? `$${cost.toFixed(2)}` : 'missing', basis: priced.length ? `${priced.length} of ${used.length} records carry a cost` : 'no record carries a cost' },
    { name: 'cost for a finished run', value: priced.length && done.length ? `$${(cost / done.length).toFixed(2)}` : 'missing', basis: 'known cost divided by finished runs' },
  ];
  const phases = [...new Set([...mine.map((r) => r.phase ?? 'unknown'), ...used.map((u) => u.phase ?? 'unknown')])].sort();
  const byPhase = phases.map((phase) => {
    const r = mine.filter((x) => (x.phase ?? 'unknown') === phase);
    const u = used.filter((x) => (x.phase ?? 'unknown') === phase);
    return { phase, runs: r.length, done: r.filter((x) => x.outcome === 'done').length, tokens: u.reduce((n, x) => n + totalTokens(x), 0), models: [...new Set(u.map((x) => x.model))].join(', ') };
  });
  return { days, runs: mine.length, kpis: list, byPhase };
}

export function kpiText(r: KpiReport): string {
  const lines = [`Agent work, last ${r.days} days (${r.runs} runs through onecrew)`, ''];
  for (const k of r.kpis) lines.push(`  ${k.name.padEnd(26)} ${k.value.padEnd(9)} ${k.basis}`);
  if (r.byPhase.length) {
    lines.push('', `  ${'phase'.padEnd(11)} ${'runs'.padEnd(5)} ${'done'.padEnd(5)} ${'tokens'.padEnd(9)} models`);
    for (const p of r.byPhase) lines.push(`  ${p.phase.padEnd(11)} ${String(p.runs).padEnd(5)} ${String(p.done).padEnd(5)} ${compact(p.tokens).padEnd(9)} ${p.models}`);
  }
  lines.push('', '  Work done in an agent\'s own screen is counted only if its transcript or telemetry was imported (onecrew usage).');
  return lines.join('\n');
}
