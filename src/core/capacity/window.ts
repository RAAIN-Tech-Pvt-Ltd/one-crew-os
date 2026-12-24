/**
 * Usage windows of a coding-agent account (a rolling five-hour session window, a weekly window, a daily quota).
 *
 * Provider truth wins: the Claude Code status line reports `rate_limits.five_hour` and `seven_day` with a reset time
 * in Unix seconds, and only after the first API response of a window. When that is not available, a window is
 * derived from local activity timestamps and reported as `estimated`.
 */
export type WindowKind = 'session' | 'weekly' | 'daily';
export type WindowSource = 'provider' | 'estimated';

export interface WindowState {
  kind: WindowKind;
  source: WindowSource;
  /** 0 to 100 when the provider reports it. */
  usedPercent?: number;
  /** Epoch milliseconds when the window resets; undefined when no window is open. */
  resetsAt?: number;
  /** Epoch milliseconds the window opened, when known. */
  startedAt?: number;
}

export type WindowPhase = 'unstarted' | 'open' | 'exhausted';

export interface WindowReading {
  phase: WindowPhase;
  /** Milliseconds until the window resets; 0 when none is open. */
  msToReset: number;
  usedPercent?: number;
}

export const SESSION_WINDOW_MS = 5 * 60 * 60 * 1000;
const EXHAUSTED_AT = 99.5;

/** Reads a window against a clock: an elapsed reset time means the window is unstarted again. */
export function readWindow(state: WindowState | undefined, now: number): WindowReading {
  if (!state || state.resetsAt === undefined || state.resetsAt <= now) return { phase: 'unstarted', msToReset: 0 };
  const phase: WindowPhase = (state.usedPercent ?? 0) >= EXHAUSTED_AT ? 'exhausted' : 'open';
  return { phase, msToReset: state.resetsAt - now, usedPercent: state.usedPercent };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/**
 * Windows from the JSON Claude Code passes to a status line command on stdin. Absent for API-key use and before the
 * first response of a session, so an empty result means "unknown", never "unused".
 */
export function parseStatuslineRateLimits(input: unknown): WindowState[] {
  if (!isRecord(input) || !isRecord(input.rate_limits)) return [];
  const out: WindowState[] = [];
  for (const [key, kind] of [['five_hour', 'session'], ['seven_day', 'weekly']] as const) {
    const raw = input.rate_limits[key];
    if (!isRecord(raw)) continue;
    const resets = num(raw.resets_at);
    const used = num(raw.used_percentage);
    if (resets === undefined && used === undefined) continue;
    out.push({
      kind,
      source: 'provider',
      usedPercent: used === undefined ? undefined : Math.min(100, Math.max(0, used)),
      resetsAt: resets === undefined ? undefined : resets * 1000,
    });
  }
  return out;
}

/**
 * The window a stream of activity timestamps implies: a window opens at the first activity after the previous one
 * ended and lasts `windowMs`. Estimated only; the provider's own accounting decides the real reset.
 */
export function deriveWindow(timestamps: number[], now: number, windowMs = SESSION_WINDOW_MS): WindowState | undefined {
  const sorted = [...timestamps].filter(Number.isFinite).sort((a, b) => a - b);
  let start: number | undefined;
  for (const t of sorted) {
    if (t > now) break;
    if (start === undefined || t >= start + windowMs) start = t;
  }
  if (start === undefined || start + windowMs <= now) return undefined;
  return { kind: 'session', source: 'estimated', startedAt: start, resetsAt: start + windowMs };
}

/**
 * The start time before `workStart` (same day, within one window) whose window boundaries put the most fresh resets
 * inside the working day `[workStart, workEnd)`. Ties go to the latest start, which wastes the least idle time.
 * Times are minutes since midnight in the caller's local zone.
 */
export function bestAnchorMinute(workStart: number, workEnd: number, windowMs = SESSION_WINDOW_MS): { start: number; resets: number[] } {
  const windowMin = Math.round(windowMs / 60000);
  let best = { start: workStart, resets: resetsInside(workStart, workStart, workEnd, windowMin) };
  for (let start = workStart; start >= workStart - windowMin; start -= 15) {
    const resets = resetsInside(start, workStart, workEnd, windowMin);
    if (resets.length > best.resets.length) best = { start, resets };
  }
  return best;
}

function resetsInside(start: number, from: number, to: number, windowMin: number): number[] {
  const out: number[] = [];
  for (let t = start + windowMin; t < to; t += windowMin) if (t >= from) out.push(t);
  return out;
}
