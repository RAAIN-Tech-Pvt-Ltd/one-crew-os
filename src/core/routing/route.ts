/**
 * A route: which provider, model, effort and account does a piece of work, written `provider:model:effort@account`
 * with every part optional: `claude:opus:high`, `codex`, `:low`, `sonnet`, `@work`, `claude:sonnet@two`.
 *
 * The model may be a size (`light`, `standard`, `heavy`), which each provider answers with its own model of that size,
 * and the provider may be `any`: whichever signed-in account has room. A list of routes is in the order to try them.
 */
import type { Provider } from '../capacity/accounts.ts';
import { TIER_ORDER, type Tier } from './kinds.ts';
import type { Effort, ModelEntry } from './router.ts';

/** The providers a route may name; the ones an account can be signed in to and started with a model. */
export const ROUTE_PROVIDERS = ['claude', 'codex', 'gemini', 'opencode'] as const satisfies readonly Provider[];
export type RouteProvider = (typeof ROUTE_PROVIDERS)[number];

export interface Route { provider?: string; model?: string; effort?: Effort; account?: string }

const EFFORTS: readonly string[] = ['low', 'medium', 'high'];
const ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/;
// Model names may contain a colon (Ollama's `llama3.2:3b`); the last `:low|medium|high` is read as effort.
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._\/\[\]:-]{0,80}$/;
const LIST = 10;

const bad = (spec: string): Error => new Error(`"${spec}" is not a route: write provider:model:effort@account, every part optional`);
const isTier = (v: string | undefined): v is Tier => (TIER_ORDER as readonly string[]).includes(v ?? '');

export function parseRoute(spec: string): Route {
  const text = spec.trim();
  const at = text.lastIndexOf('@');
  const account = at >= 0 ? text.slice(at + 1) : undefined;
  let head = at >= 0 ? text.slice(0, at) : text;
  if (account !== undefined && !ACCOUNT.test(account)) throw bad(spec);
  if (!head && !account) throw bad(spec);
  const route: Route = {};
  const colon = head.indexOf(':');
  const first = colon < 0 ? head : head.slice(0, colon);
  const named = first === 'any' || (ROUTE_PROVIDERS as readonly string[]).includes(first);
  if (named) { if (first !== 'any') route.provider = first; head = colon < 0 ? '' : head.slice(colon + 1); }
  const last = head.lastIndexOf(':');
  if (last >= 0 && EFFORTS.includes(head.slice(last + 1))) { route.effort = head.slice(last + 1) as Effort; head = head.slice(0, last); }
  if (!named && head.startsWith(':')) head = head.slice(1);
  if (!named && head.includes(':')) {
    // `one:two` with no known provider in front: the first word was meant as one.
    if (/^[a-z]+$/.test(first) && head.split(':').length === 2) throw new Error(`"${first}" is not a provider: ${ROUTE_PROVIDERS.join(', ')}, or any`);
    throw bad(spec);
  }
  if (head) { if (!MODEL.test(head)) throw bad(spec); route.model = head; }
  if (account) route.account = account;
  return route;
}

/** A list of routes, separated by `|` or a comma. */
export function parseRoutes(spec: string): Route[] {
  const parts = spec.split(/[|,]/).map((x) => x.trim());
  if (parts.length > LIST || parts.some((x) => !x)) throw new Error(`"${spec}" is not a list of routes: up to ${LIST}, separated by | or a comma`);
  return parts.map(parseRoute);
}

export function showRoute(r: Route | undefined): string {
  if (!r || !(r.provider || r.model || r.effort || r.account)) return 'automatic';
  const provider = r.provider ?? (isTier(r.model) ? 'any' : '');
  const what = [r.model, r.effort].filter(Boolean).join(':');
  return `${provider}${what ? `${provider || !r.model ? ':' : ''}${what}` : ''}${r.account ? `@${r.account}` : ''}`;
}
export const showRoutes = (rs: readonly Route[] | undefined): string => (rs?.length ? rs.map(showRoute).join(' | ') : 'automatic');

/** The model name a route means on one provider: its own, or that provider's model of the size it names. */
export function modelOn(route: Route, provider: string, catalog: readonly ModelEntry[], allowed?: readonly string[]): string | undefined {
  if (!isTier(route.model)) return route.model;
  const known = catalog.filter((m) => m.provider === provider && !m.local && (!allowed?.length || allowed.includes(m.model)));
  // A provider with no model of that size answers with its next one up, then with its largest.
  for (let t = TIER_ORDER.indexOf(route.model); t < TIER_ORDER.length; t++) {
    const hit = known.filter((m) => m.tier === TIER_ORDER[t]).sort((a, b) => a.relativeCost - b.relativeCost)[0];
    if (hit) return hit.model;
  }
  return known.sort((a, b) => TIER_ORDER.indexOf(b.tier) - TIER_ORDER.indexOf(a.tier))[0]?.model;
}
