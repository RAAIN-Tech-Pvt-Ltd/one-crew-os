/**
 * Which account runs a piece of work now, and when a window should be opened on purpose.
 *
 * Principles: capacity that expires first is spent first; an exhausted account is skipped, not retried; when
 * nothing is open the answer is "wait until X", never a guess; a window is only opened on purpose with explicit
 * opt-in, because a provider's terms and fair-use rules decide whether that is acceptable for a given plan.
 */
import type { Account } from './accounts.ts';
import { bestAnchorMinute, readWindow } from './window.ts';
import type { WindowReading, WindowState } from './window.ts';

export interface AccountCapacity {
  account: Account;
  session?: WindowState;
  weekly?: WindowState;
}

export interface PickPolicy {
  /** Skip an account whose session window is used beyond this percent (keeps a reserve). Default 95. */
  reservePercent?: number;
  /** Only these providers may run the work; empty means any. */
  providers?: string[];
  /** Accounts that already failed for this work in this attempt. */
  exclude?: string[];
  /** The model alias the work needs, when it is pinned. */
  model?: string;
}

export type Pick =
  | { action: 'run'; accountId: string; reason: string; session: WindowReading; weekly: WindowReading }
  | { action: 'wait'; until: number; accountId: string; reason: string }
  | { action: 'none'; reason: string };

const pct = (r: WindowReading): number => r.usedPercent ?? 0;

/** Chooses the account to run on, preferring the capacity that resets soonest among accounts with room. */
export function pickAccount(accounts: AccountCapacity[], now: number, policy: PickPolicy = {}): Pick {
  const reserve = policy.reservePercent ?? 95;
  const eligible = accounts.filter(({ account }) => {
    if (!account.enabled || policy.exclude?.includes(account.id)) return false;
    if (policy.providers?.length && !policy.providers.includes(account.provider)) return false;
    if (policy.model && account.models?.length && !account.models.includes(policy.model)) return false;
    return true;
  });
  if (eligible.length === 0) return { action: 'none', reason: 'no enabled account can run this work' };

  const read = eligible.map((c) => ({ c, session: readWindow(c.session, now), weekly: readWindow(c.weekly, now) }));
  const usable = read.filter((r) => r.weekly.phase !== 'exhausted' && r.session.phase !== 'exhausted' && pct(r.session) < reserve);
  if (usable.length > 0) {
    // A key is billed per use, so it runs only when no signed-in account has room.
    const keyed = (r: (typeof usable)[number]): number => (r.c.account.auth === 'api-key' ? 1 : 0);
    usable.sort((a, b) => {
      const aOpen = a.session.phase === 'open' ? 0 : 1;
      const bOpen = b.session.phase === 'open' ? 0 : 1;
      return keyed(a) - keyed(b) || aOpen - bOpen || a.session.msToReset - b.session.msToReset || a.c.account.priority - b.c.account.priority || a.c.account.id.localeCompare(b.c.account.id);
    });
    const best = usable[0]!;
    const reason = best.c.account.auth === 'api-key'
      ? 'a key, billed per use; no signed-in account here has room'
      : best.session.phase === 'open'
      ? `open session window resets in ${Math.round(best.session.msToReset / 60000)} min; spend it before it expires`
      : 'no session window is open; starting one here costs nothing already paid for';
    return { action: 'run', accountId: best.c.account.id, reason, session: best.session, weekly: best.weekly };
  }

  const waits = read
    .map((r) => ({ id: r.c.account.id, until: nextAvailable(r.session, r.weekly, now, reserve) }))
    .filter((w): w is { id: string; until: number } => w.until !== undefined)
    .sort((a, b) => a.until - b.until);
  if (waits.length === 0) return { action: 'none', reason: 'every account is exhausted with no known reset time' };
  const first = waits[0]!;
  return { action: 'wait', until: first.until, accountId: first.id, reason: 'every account is at its limit; the earliest reset is next' };
}

function nextAvailable(session: WindowReading, weekly: WindowReading, now: number, reserve: number): number | undefined {
  const times: number[] = [];
  if (weekly.phase === 'exhausted') times.push(now + weekly.msToReset);
  // The reserve, not a second hard-coded percent, decides when a session window is spent for this policy: an account
  // above it contributes its reset even though the window is not exhausted.
  if (session.phase === 'exhausted' || pct(session) >= reserve) times.push(now + session.msToReset);
  return times.length ? Math.max(...times) : undefined;
}

export interface WarmupPolicy {
  /** The person turned this on for this account. Nothing is scheduled without it. */
  enabled: boolean;
  /** The person confirmed they have read the provider's terms for scripted use of their plan. */
  termsAcknowledged: boolean;
  /** Minutes since local midnight. */
  workStartMin: number;
  workEndMin: number;
  /** 0 is Sunday. Default Monday to Friday. */
  workDays?: number[];
  windowMs?: number;
}

export interface Warmup {
  accountId: string;
  /** Minutes since local midnight on a working day. */
  atMin: number;
  /** Fresh session windows that begin inside the working day as a result. */
  freshResets: number[];
}

/**
 * When to open each account's session window so its resets land inside the working day. Returns nothing unless the
 * person enabled it and acknowledged the terms; a window already open is left alone by the caller.
 */
export function planWarmups(accounts: Account[], policy: WarmupPolicy): { warmups: Warmup[]; blocked?: string } {
  if (!policy.enabled) return { warmups: [], blocked: 'warm-up is off' };
  if (!policy.termsAcknowledged) return { warmups: [], blocked: 'warm-up needs the provider terms acknowledged' };
  const anchor = bestAnchorMinute(policy.workStartMin, policy.workEndMin, policy.windowMs);
  const warmups = accounts
    .filter((a) => a.enabled)
    .map((a) => ({ accountId: a.id, atMin: anchor.start, freshResets: anchor.resets }));
  return { warmups };
}
