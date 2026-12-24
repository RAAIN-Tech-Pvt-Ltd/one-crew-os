/**
 * The Models page's data and actions (issue 380). Every read and change is the terminal's own command (`models`,
 * `usage free-models`, `usage phase-budget`), run in this process: the page keeps no rule of its own, and a mistake gets
 * the answer the terminal gives.
 */
import { runAgentOps, type OpsIO } from '../core/agentops/cli.ts';
import type { AgentOpsStore } from '../core/agentops/store.ts';
import { POLICY_KEYS, PRESETS } from '../core/routing/policy.ts';
import { PHASES, TASK_KINDS, TIER_ORDER } from '../core/routing/kinds.ts';
import { shownProviders } from '../core/routing/screen.ts';
import type { WebAction } from './server.ts';

/** A value a person typed, never one of the command's own options. */
function word(v: unknown, what: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`${what} is required`);
  if (v.trim().startsWith('-')) throw new Error(`${what} cannot start with a dash`);
  return v.trim();
}

export function modelsPageApi(o: { root: string; store: () => AgentOpsStore; now?: () => number; localModels?: OpsIO['localModels'] }): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  const run = async (args: string[], json = false): Promise<string> => {
    const out: string[] = [], err: string[] = [];
    const code = await runAgentOps(args[0] === 'models' ? [...args, '--cwd', o.root] : args, json, { out: (t) => out.push(t), err: (t) => err.push(t), store: o.store(), now: o.now ?? Date.now, ...(o.localModels ? { localModels: o.localModels } : {}) });
    if (code !== 0) throw new Error(err.join('\n').split('\n')[0] || 'the command failed');
    return out.join('\n');
  };
  const read = async (...args: string[]): Promise<Record<string, unknown>> => JSON.parse(await run(args, true)) as Record<string, unknown>;
  const say = async (...args: string[]): Promise<{ said: string }> => ({ said: (await run(args)).split('\n')[0]! });
  /** A change to the shared list edits a file others get, so it needs a confirm; one to your own list does not. */
  const whose = (b: Record<string, unknown>): string[] => {
    if (b.shared !== true) return [];
    if (b.confirm !== true) throw new Error('this changes the project\'s shared list; send confirm: true to proceed');
    return ['--shared'];
  };
  return {
    endpoints: {
      models: async () => {
        const store = o.store();
        const settings = store.settings();
        return {
          ...(await read('models', 'list')),
          kinds: TASK_KINDS, keys: POLICY_KEYS, tiers: TIER_ORDER,
          providers: shownProviders(store.accounts()),
          presets: Object.entries(PRESETS).map(([name, p]) => ({ name, what: p.what })),
          mode: (await read('models', 'mode')).mode,
          askSmallModel: settings.askKind === true,
          freeModels: await read('usage', 'free-models'),
          phases: Object.entries(PHASES).map(([phase, what]) => ({ phase, what, ...settings.phaseBudgets?.[phase] })),
        };
      },
      // What `models explain` prints, as data: it starts no agent and asks no model.
      'models-explain': (q) => {
        const item = q.get('item'), kind = q.get('kind');
        if (item) return read('models', 'explain', '--item', word(item, 'item'));
        return read('models', 'explain', word(q.get('request'), 'the request'), ...(kind ? ['--kind', word(kind, 'kind')] : []), ...(q.get('staged') === '1' ? ['--staged'] : []));
      },
    },
    actions: {
      'models-prefer': { run: (b) => say('models', 'prefer', word(b.kind, 'kind'), word(b.routes, 'routes'), ...whose(b)) },
      'models-reset': { run: (b) => {
        if (b.kind === undefined && b.confirm !== true) throw new Error('this clears every kind; send confirm: true to proceed');
        return say('models', 'reset', ...(b.kind === undefined ? [] : [word(b.kind, 'kind')]), ...whose(b));
      } },
      // A preset replaces every list, so the browser must say it means it.
      'models-preset': { confirm: true, run: (b) => {
        const agents = b.providers === undefined ? [] : b.providers;
        if (!Array.isArray(agents)) throw new Error('providers must be a list');
        return say('models', 'preset', word(b.preset, 'preset'), ...agents.map((a) => word(a, 'a provider')), ...whose(b));
      } },
      'models-mode': { run: (b) => say('models', 'mode', word(b.mode, 'mode')) },
      'models-kinds': { run: (b) => { if (typeof b.on !== 'boolean') throw new Error('on is true or false'); return say('models', 'kinds', b.on ? 'on' : 'off'); } },
      'free-models-filter': { run: (b) => say('usage', 'free-models', '--filter', word(b.filter, 'filter')) },
      'phase-budget': { run: (b) => {
        const limit = (v: unknown): string => (v === undefined || v === null || v === '' ? 'none' : String(v));
        return say('usage', 'phase-budget', word(b.phase, 'phase'), '--retries', limit(b.retries), '--max-tier', limit(b.maxTier));
      } },
    },
  };
}
