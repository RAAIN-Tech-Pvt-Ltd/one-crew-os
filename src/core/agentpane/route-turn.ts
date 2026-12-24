/**
 * Which model a turn in the deck runs on: the first route on the list for its kind of work that can run now. On the
 * session's own agent the turn runs with that model, and one line says so. On another agent the turn stays here and the
 * route is given back, so a hand-over can be offered. Without a list a session keeps the model its account starts with.
 *
 * Three rules keep it calm. A model set with /model holds until /model auto. A mixed run of requests does not flip the
 * model back and forth: a switch needs a kind the last two turns were not, or the same kind twice in a row, or the
 * person's word. And a conversation never moves to a model that cannot hold it.
 */
import { capabilityProblem } from '../agentops/capabilities.ts';
import { isFreeModel, judgeOpencode } from '../agentops/fallback.ts';
import { capacities } from '../agentops/runner.ts';
import type { AgentOpsStore } from '../agentops/store.ts';
import type { Account } from '../capacity/accounts.ts';
import { SURE, type KindDecision } from '../routing/kinds.ts';
import { forbiddenProviders, preferred } from '../routing/policy.ts';
import { showRoute } from '../routing/route.ts';
import type { Effort } from '../routing/router.ts';
import { walk, type PassedOver, type Walked } from '../routing/walk.ts';
import type { PaneSession } from './sessions.ts';

export interface TurnRoute {
  model?: string;
  effort?: Effort | string;
  /** The one line the conversation shows when the model changes, or when it was wanted and could not. */
  notice?: string;
  /** The first route that can run is on another agent or account. */
  elsewhere?: NonNullable<Walked['taken']>;
  /** The route the turn runs on, and the ones before it with the reason, for the run's record. */
  route?: string;
  passed: PassedOver[];
}

export function routeTurn(session: PaneSession, decided: KindDecision, ops: AgentOpsStore, cwd: string, now: number, problem: typeof capabilityProblem = capabilityProblem): TurnRoute {
  const keep = { ...(session.routed?.model ? { model: session.routed.model } : {}), ...(session.effort ?? session.routed?.effort ? { effort: session.effort ?? session.routed?.effort } : {}) };
  if (session.model) return { model: session.model, ...(session.effort ? { effort: session.effort } : {}), passed: [] };
  if (session.mode === 'pinned') return { ...keep, passed: [] };
  const list = preferred(decided.kind, ops.home, cwd);
  if (!list) return { ...keep, passed: [] };
  // A guess that is not sure is no reason to change anything.
  if (decided.confidence < SURE) return { ...keep, passed: [] };
  const last = (session.kinds ?? []).slice(-2);
  if (decided.source !== 'person' && last.includes(decided.kind) && last.at(-1) !== decided.kind) return { ...keep, passed: [] };

  const catalog = ops.catalog();
  const settings = ops.settings();
  const id = session.account || session.provider;
  // A session on the program's own sign-in has no account of its own on the list; it runs all the same.
  const known = ops.accounts().filter((a) => a.enabled);
  const own: Account = known.find((a) => a.id === id) ?? { id, provider: session.provider, label: id, auth: 'cli-default', priority: 0, enabled: true };
  const used = session.context?.used;
  const context = (accounts: Account[]) => ({
    accounts: capacities(ops, accounts, new Map(), now), catalog, now, reservePercent: settings.reservePercent, forbidden: forbiddenProviders(cwd), ...(used ? { holds: used } : {}),
    refused: (provider: string, model: string) => { if (provider !== 'opencode' || !isFreeModel(model)) return undefined; const v = judgeOpencode(model, settings.freeModels); return v.allowed ? undefined : v.reason; },
  });
  const passed: PassedOver[] = [];
  for (const route of list.routes) {
    const here = walk([route], context([own]));
    if (!here.taken) {
      const there = walk([route], context(known.filter((a) => a.id !== own.id)));
      if (there.taken) return { ...keep, elsewhere: there.taken, passed };
      // The reason that is about this session says more than "nobody is signed in to it".
      const mine = !route.provider || route.provider === own.provider;
      passed.push((mine ? here.passed[0] : there.passed[0]) ?? { route: showRoute(route), why: 'it cannot run now' });
      continue;
    }
    const { model, effort } = here.taken;
    const next = { ...(model ? { model } : {}), ...(session.effort ?? effort ? { effort: session.effort ?? effort } : {}), route: here.taken.route, passed };
    if (model === session.routed?.model || (!model && !session.routed)) return next;
    const cannot = session.resume ? problem(session.provider, 'modelSwitch') : null;
    if (cannot) return { ...keep, passed, notice: `-- ${decided.kind} work prefers ${model ?? 'the default model'}, but this conversation keeps its model: ${cannot.text}` };
    return { ...next, notice: `-- ${decided.kind} work: using ${model ?? 'the default model'}${effort ? ` at ${effort} effort` : ''} (${list.source === 'yours' ? 'your' : 'the project\'s'} list; /model <name> pins one)` };
  }
  const tight = passed.find((p) => / holds .* tokens, and this conversation has /.test(p.why));
  return { ...keep, passed, ...(tight ? { notice: `-- ${decided.kind} work prefers ${tight.route}, but this conversation keeps its model: ${tight.why}` } : {}) };
}
