/**
 * The model screen: for every kind of work, the ordered routes in force, where the list comes from, the model each
 * route means today with its cost, and a warning when a model cannot hold what the work usually reads. Local models
 * appear only when a local server answers.
 */
import { readFileSync } from 'node:fs';
import { KINDS, TASK_KINDS, type TaskKind, type Tier } from './kinds.ts';
import { FORBIDDEN, forbiddenProviders, preferred, type PolicyKey } from './policy.ts';
import { modelOn, ROUTE_PROVIDERS, showRoute } from './route.ts';
import { selectModel, type ModelEntry } from './router.ts';

const COST: Record<Tier, string> = { light: 'low', standard: 'medium', heavy: 'high' };
const SESSION = 'the screen opened by agent start';

export interface ScreenRoute {
  /** As it is written in the list; for an automatic row, the provider alone. */
  route: string;
  provider: string;
  /** The model it means today, or null when the agent's own default applies. */
  model: string | null;
  effort: string | null;
  account: string | null;
  cost: string | null;
  context: number | null;
  warning?: string;
}
export interface ScreenRow {
  key: PolicyKey;
  what: string;
  source: 'yours' | 'project' | 'automatic';
  why: string;
  /** The tokens this work usually reads, an assumption. */
  need: number | null;
  /** In the order they are tried. */
  routes: ScreenRoute[];
}

function readSourceFile(path: string): unknown {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

/**
 * One row per kind, then the session screen, then each sub-agent with a list. `providers` are the ones to show an
 * automatic choice for and to spell `any` out for: the signed-in ones where there are any.
 */
export function screenRows(home: string, cwd: string, catalog: readonly ModelEntry[], providers: readonly string[] = ['claude', 'codex', 'gemini'], source: (path: string) => unknown = readSourceFile): ScreenRow[] {
  // One render reads each source file at most once; a render is a fresh look, so an edit since the last one counts.
  const sources = new Map<string, unknown>();
  const read = (path: string): unknown => { if (!sources.has(path)) sources.set(path, source(path)); return sources.get(path); };
  const forbidden = forbiddenProviders(cwd);
  const agents = Object.keys((read(`${home}/model-policy.json`) ?? {}) as object).filter((k) => k.startsWith('agent:'));
  const row = (key: PolicyKey, what: string, need: number | null): ScreenRow => {
    const entry = (provider: string, model: string | null): Pick<ScreenRoute, 'cost' | 'context' | 'warning'> => {
      const e = catalog.find((m) => m.provider === provider && m.model === model);
      const warning = forbidden.includes(provider) ? `never used: ${FORBIDDEN}`
        : need !== null && e && e.contextTokens < need ? `holds ${e.contextTokens.toLocaleString('en-US')} tokens, below the ~${need.toLocaleString('en-US')} this work usually reads` : undefined;
      return { cost: e ? COST[e.tier] : null, context: e?.contextTokens ?? null, ...(warning ? { warning } : {}) };
    };
    const set = preferred(key, home, cwd, read);
    if (set) {
      const routes = set.routes.flatMap((r): ScreenRoute[] => (r.provider ? [r.provider] : providers).map((provider) => {
        const model = modelOn(r, provider, catalog) ?? null;
        return { route: showRoute(r), provider, model, effort: r.effort ?? null, account: r.account ?? null, ...entry(provider, model) };
      }));
      const whose = set.source === 'yours' ? 'your list' : 'the project\'s list (.onecrew/standards.json)';
      return { key, what, need, source: set.source, why: set.key === key ? whose : `${whose} for ${set.key}`, routes };
    }
    if (key === 'session') return { key, what, need, source: 'automatic', why: 'each agent\'s own default', routes: [] };
    let why = '';
    const routes = providers.filter((p) => !forbidden.includes(p)).flatMap((provider): ScreenRoute[] => {
      const auto = selectModel({ kind: key as TaskKind }, catalog as ModelEntry[], { providers: [provider] });
      if (auto) why ||= auto.reasons[0] ?? '';
      return [{ route: provider, provider, model: auto?.model ?? null, effort: auto?.effort ?? null, account: null, ...entry(provider, auto?.model ?? null) }];
    });
    return { key, what, need, source: 'automatic', why: why || 'each agent\'s own default', routes };
  };
  return [
    ...TASK_KINDS.map((k) => row(k, KINDS[k].what, KINDS[k].context)),
    row('session', SESSION, null),
    ...agents.map((a) => row(a as PolicyKey, `the sub-agent ${a.slice(6)}`, null)),
  ];
}

/** The providers to show: those with an account that is on, or the usual three when nobody is signed in yet. */
export function shownProviders(accounts: readonly { provider: string; enabled: boolean }[]): string[] {
  const on = new Set(accounts.filter((a) => a.enabled).map((a) => a.provider));
  const known = ROUTE_PROVIDERS.filter((p) => on.has(p));
  return known.length ? known : ['claude', 'codex', 'gemini'];
}

export interface Local { server: string; models: string[] }

/** Asks a local Ollama server what it has. Null when nothing answers: a local model is offered only when it is really there. */
export async function detectLocal(fetcher: typeof fetch = fetch, url = 'http://127.0.0.1:11434/api/tags'): Promise<Local | null> {
  try {
    const res = await fetcher(url, { signal: AbortSignal.timeout(800) });
    if (!res.ok) return null;
    const body = (await res.json()) as { models?: { name?: string }[] };
    const models = (body.models ?? []).map((m) => m.name ?? '').filter(Boolean);
    return models.length ? { server: 'ollama', models } : null;
  } catch { return null; }
}

export function renderScreen(rows: readonly ScreenRow[], local: Local | null): string {
  const out: string[] = [];
  for (const r of rows) {
    out.push(`${r.key} - ${r.what}   (${r.source}: ${r.why})`);
    r.routes.forEach((x, i) => {
      const model = x.model ? `${x.model}${x.effort ? `:${x.effort}` : ''}` : `agent default${x.effort ? `:${x.effort}` : ''}`;
      const order = r.source === 'automatic' ? ' ' : String(i + 1);
      out.push(`  ${order} ${x.provider.padEnd(8)} ${model.padEnd(18)} ${`cost ${x.cost ?? '-'}`.padEnd(12)}${x.account ? ` account ${x.account}` : ''}`.trimEnd());
      if (x.warning) out.push(`      warning: ${x.warning}`);
    });
  }
  out.push('');
  out.push(local ? `local models (${local.server} is running): ${local.models.join(', ')}\n  Use one through OpenCode: onecrew models prefer docs opencode:ollama/${local.models[0]}` : 'local models: no local server detected (looked for Ollama on 127.0.0.1:11434)');
  out.push('Numbered routes are tried in that order; without a list the first account with room is used.');
  out.push('Change one: onecrew models prefer <kind> <route,route,...> [--shared]   all at once: onecrew models preset balanced|quality|saver');
  return out.join('\n');
}
