/** Grouping and totals over usage records, by any dimensions and a time bucket. */
import { totalTokens } from './record.ts';
import type { Bucket, Dimension, UsageRecord } from './record.ts';

export interface Row {
  /** Dimension values in the requested order, then the bucket label when a bucket was asked for. */
  key: string[];
  records: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  /** Cost by certainty. They are never added together. */
  costReported: number;
  costEstimated: number;
  /** Records with no cost at all. */
  costUnknownRecords: number;
}

export function bucketLabel(ts: number, bucket: Bucket): string {
  const d = new Date(ts);
  const iso = d.toISOString();
  switch (bucket) {
    case 'hour': return iso.slice(0, 13) + ':00Z';
    case 'day': return iso.slice(0, 10);
    case 'month': return iso.slice(0, 7);
    case 'week': {
      const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
      day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
      return day.toISOString().slice(0, 10);
    }
    default: return '';
  }
}

export function aggregate(records: UsageRecord[], by: Dimension[], bucket: Bucket = 'none'): Row[] {
  const rows = new Map<string, Row>();
  for (const r of records) {
    const key = by.map((d) => r[d] ?? '(none)');
    if (bucket !== 'none') key.push(bucketLabel(r.ts, bucket));
    const id = JSON.stringify(key);
    let row = rows.get(id);
    if (!row) {
      row = { key, records: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costReported: 0, costEstimated: 0, costUnknownRecords: 0 };
      rows.set(id, row);
    }
    row.records++;
    row.inputTokens += r.inputTokens;
    row.outputTokens += r.outputTokens;
    row.cacheReadTokens += r.cacheReadTokens;
    row.cacheWriteTokens += r.cacheWriteTokens;
    row.totalTokens += totalTokens(r);
    if (r.costKind === 'reported') row.costReported += r.costUsd ?? 0;
    else if (r.costKind === 'estimated') row.costEstimated += r.costUsd ?? 0;
    else row.costUnknownRecords++;
  }
  return [...rows.values()].sort((a, b) => b.totalTokens - a.totalTokens || a.key.join('/').localeCompare(b.key.join('/')));
}

export function filterRecords(records: UsageRecord[], f: { from?: number; to?: number } & Partial<Record<Dimension, string>>): UsageRecord[] {
  return records.filter((r) => {
    if (f.from !== undefined && r.ts < f.from) return false;
    if (f.to !== undefined && r.ts >= f.to) return false;
    for (const d of ['provider', 'model', 'account', 'project', 'task', 'session', 'user', 'source'] as const) {
      const want = f[d];
      // A trailing * matches a prefix: `schedule:*` is every automation's usage and nothing else.
      if (want !== undefined && !(want.endsWith('*') ? (r[d] ?? '').startsWith(want.slice(0, -1)) : r[d] === want)) return false;
    }
    return true;
  });
}
