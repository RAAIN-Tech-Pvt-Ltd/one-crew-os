/**
 * Classifies why an agent run stopped, so the scheduler can wait, switch account, switch provider or give up.
 * The patterns are examples of provider wording and are data a person can extend (`extra`); a provider changing
 * its wording makes a failure `unknown`, which is reported, never treated as a limit.
 */
export type FailureKind = 'session-limit' | 'weekly-limit' | 'rate-limit' | 'overloaded' | 'auth' | 'network' | 'unknown';

export interface Classified {
  kind: FailureKind;
  /** Whether switching account or provider can help (limits and auth) versus waiting (overload, network). */
  switchHelps: boolean;
  /** Epoch ms the provider said capacity returns, when the text says so with an absolute time. */
  resetsAt?: number;
}

interface Pattern {
  kind: FailureKind;
  re: RegExp;
}

export const DEFAULT_PATTERNS: Pattern[] = [
  { kind: 'weekly-limit', re: /(weekly|7[- ]day) (usage )?limit/i },
  { kind: 'session-limit', re: /(5[- ]hour|five[- ]hour|session) (usage )?limit (reached|hit)|usage limit reached/i },
  { kind: 'rate-limit', re: /rate[ _-]?limit|too many requests|\b429\b/i },
  { kind: 'overloaded', re: /overloaded|\b529\b|\b503\b|service unavailable/i },
  { kind: 'auth', re: /not logged in|please (run )?\/?login|invalid (api )?key|\b401\b|\b403\b|authentication/i },
  { kind: 'network', re: /ECONNRESET|ETIMEDOUT|ENOTFOUND|network error|socket hang up/i },
];

const SWITCH_HELPS = new Set<FailureKind>(['session-limit', 'weekly-limit', 'rate-limit', 'auth']);

/** Classifies output text from a run; the first matching pattern wins, so list specific patterns first. */
export function classifyFailure(text: string, now: number, extra: Pattern[] = []): Classified {
  for (const p of [...extra, ...DEFAULT_PATTERNS]) {
    if (p.re.test(text)) return { kind: p.kind, switchHelps: SWITCH_HELPS.has(p.kind), resetsAt: parseResetTime(text, now) };
  }
  return { kind: 'unknown', switchHelps: false };
}

/**
 * An absolute reset time in the text: an ISO timestamp, or a clock time such as "3pm" / "15:30" that is taken as the
 * next such time in the local zone. Returns undefined when the text gives none.
 */
export function parseResetTime(text: string, now: number): number | undefined {
  const iso = /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))\b/.exec(text);
  if (iso) {
    const t = Date.parse(iso[1]!);
    if (Number.isFinite(t)) return t;
  }
  const clock = /resets?(?: at)?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(text);
  if (!clock) return undefined;
  let hour = Number(clock[1]);
  const minute = Number(clock[2] ?? 0);
  const meridiem = clock[3]?.toLowerCase();
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return undefined;
  const at = new Date(now);
  at.setHours(hour, minute, 0, 0);
  if (at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}
