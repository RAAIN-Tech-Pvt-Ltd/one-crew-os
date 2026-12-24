/**
 * Usage from Claude Code's local session transcripts (`~/.claude/projects/<project>/<session-id>.jsonl`).
 *
 * The transcript format is not a stable contract and changes between versions, so this reader is tolerant: it takes
 * assistant entries that carry a `message.usage` object, skips every other line and counts what it skipped. Cost is
 * never taken from the transcript; it is `unknown` unless the caller prices it.
 */
import type { UsageRecord } from './record.ts';

export interface ParseResult {
  records: UsageRecord[];
  /** Lines that were not JSON or not an assistant usage entry. */
  skipped: number;
}

const rec = (v: unknown): Record<string, unknown> | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

export function parseClaudeTranscript(text: string, context: { account?: string; project?: string; task?: string; user?: string } = {}): ParseResult {
  const records: UsageRecord[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      skipped++;
      continue;
    }
    const e = rec(entry);
    const message = rec(e?.message);
    const usage = rec(message?.usage);
    const ts = typeof e?.timestamp === 'string' ? Date.parse(e.timestamp) : NaN;
    if (!e || e.type !== 'assistant' || !message || !usage || !Number.isFinite(ts) || typeof message.model !== 'string') {
      skipped++;
      continue;
    }
    const session = typeof e.sessionId === 'string' ? e.sessionId : undefined;
    const key = `${String(message.id ?? '')}:${String(e.requestId ?? '')}`;
    if (key !== ':' && seen.has(key)) continue;
    seen.add(key);
    records.push({
      id: key !== ':' ? `claude:${session ?? ''}:${key}` : `claude:${session ?? ''}:${ts}:${records.length}`,
      ts,
      provider: 'claude',
      model: message.model,
      session,
      ...context,
      inputTokens: n(usage.input_tokens),
      outputTokens: n(usage.output_tokens),
      cacheReadTokens: n(usage.cache_read_input_tokens),
      cacheWriteTokens: n(usage.cache_creation_input_tokens),
      costKind: 'unknown',
      source: 'transcript',
    });
  }
  return { records, skipped };
}

/** Prices records with a per-million-token table; the result is `estimated`, never `reported`. */
export type PriceTable = Record<string, { input: number; output: number; cacheRead?: number; cacheWrite?: number }>;

export function priceRecords(records: UsageRecord[], table: PriceTable): UsageRecord[] {
  return records.map((r) => {
    if (r.costKind === 'reported') return r;
    const p = table[r.model] ?? table[`${r.provider}/${r.model}`];
    if (!p) return r;
    const cost =
      (r.inputTokens * p.input + r.outputTokens * p.output + r.cacheReadTokens * (p.cacheRead ?? p.input) + r.cacheWriteTokens * (p.cacheWrite ?? p.input)) / 1_000_000;
    return { ...r, costUsd: cost, costKind: 'estimated' };
  });
}
