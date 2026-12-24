/**
 * Takes the first route of a list that can run now, and says why each one before it was passed over: the company
 * forbids the provider, nobody is signed in to it, its accounts are at their limits, the trust filter refuses the model,
 * the model cannot hold the conversation, or the work may not leave this machine. It starts nothing, so the same walk
 * answers `models explain`.
 */
import type { Account } from '../capacity/accounts.ts';
import { pickAccount, type AccountCapacity, type Pick } from '../capacity/planner.ts';
import { FORBIDDEN } from './policy.ts';
import { modelOn, showRoute, type Route } from './route.ts';
import type { Effort, ModelEntry } from './router.ts';

/** Whether a model runs on this machine: OpenCode reaches a local Ollama server under this name. */
export const isLocalModel = (provider: string, model: string | undefined): boolean => provider === 'opencode' && (model ?? '').startsWith('ollama/');

export interface WalkContext {
  accounts: AccountCapacity[];
  catalog: readonly ModelEntry[];
  now: number;
  reservePercent?: number;
  forbidden?: readonly string[];
  /** The conversation or the reading so far, in tokens, when it was measured. */
  holds?: number;
  sensitive?: boolean;
  /** The trust filter: why this model may not be used, or undefined. */
  refused?: (provider: string, model: string) => string | undefined;
}

export interface PassedOver { route: string; why: string }
export interface Walked {
  taken?: { route: string; account: Account; model?: string; effort?: Effort; why: string };
  passed: PassedOver[];
}

const clock = (t: number): string => new Date(t).toISOString().slice(11, 16);

export function walk(routes: readonly Route[], c: WalkContext): Walked {
  const passed: PassedOver[] = [];
  for (const route of routes) {
    const name = showRoute(route);
    const pass = (why: string): void => { passed.push({ route: name, why }); };
    if (route.provider && c.forbidden?.includes(route.provider)) { pass(FORBIDDEN); continue; }
    // `any` leaves OpenCode out, which is the last resort, unless it is all there is.
    const others = c.accounts.some((a) => a.account.provider !== 'opencode');
    let able = c.accounts.filter(({ account: a }) => (route.account ? a.id === route.account : true)
      && (route.provider ? a.provider === route.provider : route.account !== undefined || a.provider !== 'opencode' || !others)
      && !c.forbidden?.includes(a.provider));
    if (!able.length) { pass(route.account ? `no ${route.provider ?? ''} account ${route.account} is signed in here`.replace('  ', ' ') : `no ${route.provider ?? ''} account is signed in here`.replace('  ', ' ')); continue; }
    const model = (a: Account): string | undefined => modelOn(route, a.provider, c.catalog, a.models);
    let why = '';
    able = able.filter(({ account: a }) => {
      const m = model(a);
      const holds = c.catalog.find((e) => e.provider === a.provider && e.model === m)?.contextTokens;
      const no = c.sensitive && !isLocalModel(a.provider, m) ? 'this work may not leave this machine, and the model is not a local one'
        : m && c.refused?.(a.provider, m) || (m && a.models?.length && !a.models.includes(m) ? `account ${a.id} does not offer ${m}` : '')
        || (c.holds !== undefined && holds !== undefined && holds < c.holds ? `${m} holds ${holds.toLocaleString('en-US')} tokens, and this conversation has ${c.holds.toLocaleString('en-US')}` : '');
      if (no) why ||= no;
      return !no;
    });
    if (!able.length) { pass(why); continue; }
    const pick: Pick = pickAccount(able, c.now, c.reservePercent === undefined ? {} : { reservePercent: c.reservePercent });
    if (pick.action !== 'run') { pass(pick.action === 'wait' ? `${able.length === 1 ? `account ${able[0]!.account.id} is` : 'its accounts are'} at the limit until ${clock(pick.until)} UTC` : 'its accounts are at their limits, with no known reset'); continue; }
    const account = able.find((a) => a.account.id === pick.accountId)!.account;
    const m = model(account);
    return { taken: { route: name, account, ...(m ? { model: m } : {}), ...(route.effort ? { effort: route.effort } : {}), why: pick.reason }, passed };
  }
  return { passed };
}
