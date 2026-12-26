/**
 * Which models each kind of work prefers: an ordered list of routes, across providers. A person's list wins over the
 * project's shared one (the closest folder first), which wins over automatic routing, where each provider answers with
 * its own model of the size the work needs. A company rule can forbid a provider for a repository, and that holds over
 * every list. A failed check still escalates past any of them.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Provider } from '../capacity/accounts.ts';
import { findStandardsRoot } from '../standards/checks.ts';
import { companyLayer, foldersUp } from '../standards/layers.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { isKind, phaseOf, TASK_KINDS, type TaskKind } from './kinds.ts';
import { modelOn, parseRoute, showRoute, type Route } from './route.ts';
import type { Effort, ModelEntry } from './router.ts';

/** What a list can be set for: a kind of work, the screen `agent start` opens, or one sub-agent by its name. */
export type PolicyKey = TaskKind | 'session' | `agent:${string}`;
/** `{ "plan": ["claude:opus:high", "codex:heavy"] }`, as written in files. */
export type Policy = Partial<Record<PolicyKey, string[]>>;

const AGENT = /^agent:[A-Za-z0-9][\w.-]{0,60}$/;
export const isPolicyKey = (key: string): key is PolicyKey => isKind(key) || key === 'session' || AGENT.test(key);
export const POLICY_KEYS: readonly string[] = [...TASK_KINDS, 'session', 'agent:<name>'];

export interface Preset { what: string; /** The size and effort of model each kind gets. */ sizes: Partial<Record<TaskKind, string>>; /** The model of Claude Code's own screen; the others keep theirs. */ session: string }
export const PRESETS: Record<string, Preset> = {
  balanced: {
    what: 'strong model to plan and review, faster one to build (recommended)',
    sizes: { plan: 'heavy:high', review: 'heavy:medium', implement: 'standard:medium', fix: 'standard:medium', research: 'standard:medium', docs: 'light:low', chat: 'light:low' },
    session: 'opusplan',
  },
  quality: {
    what: 'the strong model for planning, building and review; uses much more of a limit or budget',
    sizes: { plan: 'heavy:high', review: 'heavy:high', implement: 'heavy:medium', fix: 'heavy:high', research: 'heavy:medium', docs: 'standard:low', chat: 'standard:low' },
    session: 'opus',
  },
  saver: {
    what: 'the faster and lighter models; stretches a limit or budget',
    sizes: { plan: 'standard:high', review: 'standard:medium', implement: 'standard:low', fix: 'standard:medium', research: 'standard:low', docs: 'light:low', chat: 'light:low' },
    session: 'sonnet',
  },
};

/** The lists a preset stands for: for the providers named, each with its own preset and in that order, or for `any`. */
export function presetPolicy(chosen: readonly { provider?: Provider; preset: string }[]): Policy {
  const out: Policy = {};
  for (const { provider, preset } of chosen) {
    const p = PRESETS[preset];
    if (!p) throw new Error(`"${preset}" is not a preset: ${Object.keys(PRESETS).join(', ')}`);
    for (const [kind, size] of Object.entries(p.sizes) as [TaskKind, string][]) (out[kind] ??= []).push(`${provider ?? 'any'}:${size}`);
    if (!provider || provider === 'claude') (out.session ??= []).push(`claude:${p.session}`);
  }
  return out;
}

const personalFile = (home: string): string => join(home, 'model-policy.json');
export const personalPolicy = (home: string): Policy => readRecord<Policy>(personalFile(home), {});
export const savePersonalPolicy = (home: string, policy: Policy): void => writeJsonAtomic(personalFile(home), policy);

/** Reads one JSON policy source; a missing or unreadable file reads as absent. */
export type PolicyReader = (path: string) => unknown;
const readSource: PolicyReader = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')) as unknown; } catch { return null; } };

export interface Preferred { routes: Route[]; source: 'yours' | 'project'; /** The key the list was set for: the kind itself, or the kind its group is named after. */ key: PolicyKey }

/** The routes of a list; an entry that is not a route is left out, since a list is edited by hand too. */
function routesOf(list: unknown): Route[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((x) => { try { return typeof x === 'string' ? [parseRoute(x)] : []; } catch { return []; } });
}

/** `refactor` follows `implement` when it has no list of its own, and so on; the session screen and an agent follow nothing. */
const lookups = (key: PolicyKey): PolicyKey[] => (isKind(key) ? [...new Set<PolicyKey>([key, phaseOf(key) as TaskKind])] : [key]);

/**
 * The list in force for a key in a folder, or undefined for automatic routing. `home` is onecrew's agent data folder,
 * `from` the folder the work runs in. `read` replaces the disk read, so a screen reads every source once per render.
 */
export function preferred(key: PolicyKey, home: string, from: string | null, read: PolicyReader = readSource): Preferred | undefined {
  const find = (policy: Policy | undefined | null, source: Preferred['source']): Preferred | undefined => {
    for (const k of lookups(key)) { const routes = routesOf(policy?.[k]); if (routes.length) return { routes, source, key: k }; }
    return undefined;
  };
  const mine = find(read(personalFile(home)) as Policy | null, 'yours');
  if (mine) return mine;
  const root = from ? findStandardsRoot(from) : null;
  if (!from || !root) return undefined;
  for (const folder of foldersUp(from, root)) {
    const found = find((read(join(folder, '.onecrew', 'standards.json')) as { models?: Policy } | null)?.models, 'project');
    if (found) return found;
  }
  return undefined;
}

/** The providers a company rule forbids for the repository a folder is in. */
export function forbiddenProviders(from: string | null): readonly string[] {
  const root = from ? findStandardsRoot(from) : null;
  return (root && companyLayer(root)?.forbiddenProviders) || [];
}
export const FORBIDDEN = 'your company does not allow it for this repository (.onecrew/company-rules.json)';

export interface Resolved { model?: string; effort?: Effort; source: Preferred['source']; route: string }

/** What the list in force says for one provider, when the caller has already settled on that provider. */
export function choiceFor(key: PolicyKey, provider: string, home: string, from: string | null, catalog: readonly ModelEntry[], o: { account?: string; allowed?: readonly string[] } = {}): Resolved | undefined {
  const list = preferred(key, home, from);
  const route = list?.routes.find((r) => (!r.provider || r.provider === provider) && (!r.account || !o.account || r.account === o.account) && (r.provider || !r.model || modelOn(r, provider, catalog) !== undefined));
  if (!list || !route) return undefined;
  const model = modelOn(route, provider, catalog, o.allowed);
  return { ...(model ? { model } : {}), ...(route.effort ? { effort: route.effort } : {}), source: list.source, route: showRoute(route) };
}
