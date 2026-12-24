/**
 * One unit of agent usage. Cost carries its own certainty so a total never silently mixes a provider-reported
 * figure with an estimate (REQ-USE-001).
 */
export type CostKind = 'reported' | 'estimated' | 'unknown';
export type UsageSource = 'transcript' | 'otel' | 'statusline' | 'run' | 'manual';

export interface UsageRecord {
  /** Stable id used to drop duplicates when the same usage is read twice or merged from another machine. */
  id: string;
  /** Epoch milliseconds. */
  ts: number;
  provider: string;
  model: string;
  account?: string;
  project?: string;
  /** The work item or task the usage belongs to. */
  task?: string;
  /** The phase of work: plan, implement, review and so on. */
  phase?: string;
  session?: string;
  /** The person, for a shared ledger; never an email address. */
  user?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd?: number;
  costKind: CostKind;
  source: UsageSource;
}

export const DIMENSIONS = ['provider', 'model', 'phase', 'account', 'project', 'task', 'session', 'user', 'source'] as const;
export type Dimension = (typeof DIMENSIONS)[number];
export type Bucket = 'hour' | 'day' | 'week' | 'month' | 'none';

export const totalTokens = (r: UsageRecord): number => r.inputTokens + r.outputTokens + r.cacheReadTokens + r.cacheWriteTokens;

/** Whether a parsed object is a usable record; used when reading files another tool or machine wrote. */
export function isUsageRecord(v: unknown): v is UsageRecord {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  const nums = ['ts', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'];
  return (
    typeof r.id === 'string' &&
    typeof r.provider === 'string' &&
    typeof r.model === 'string' &&
    nums.every((k) => typeof r[k] === 'number' && Number.isFinite(r[k])) &&
    (r.costKind === 'reported' || r.costKind === 'estimated' || r.costKind === 'unknown')
  );
}
