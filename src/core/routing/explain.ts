/**
 * Which model each step of a request or of a work item would use, before anything runs: its kind and what decided it,
 * the route it would take, and each route passed over with the reason. It starts no agent and asks no model; it uses the
 * same lists, limits and rules a run does, as they stand now. An item comes after the open items it depends on.
 */
import { missingKey } from '../capacity/accounts.ts';
import { isFreeModel, judgeOpencode } from '../agentops/fallback.ts';
import { capacities } from '../agentops/runner.ts';
import type { AgentOpsStore } from '../agentops/store.ts';
import { pickAccount } from '../capacity/planner.ts';
import { findStandardsRoot } from '../standards/checks.ts';
import { OPEN, type Item, type Queue } from '../work/model.ts';
import { kindOf, STAGES, type KindContext, type KindDecision, type Tier } from './kinds.ts';
import { FORBIDDEN, forbiddenProviders, preferred } from './policy.ts';
import { projectSensitive, selectModel } from './router.ts';
import { isLocalModel, walk, type PassedOver } from './walk.ts';

const COST: Record<Tier, string> = { light: 'low', standard: 'medium', heavy: 'high' };

export interface ExplainedStep {
  step: string;
  kind: KindDecision;
  /** What would run it; absent when nothing can, and `stopped` says why. */
  route?: { provider: string; account: string; model: string | null; effort: string | null; cost: string | null; why: string };
  passed: PassedOver[];
  stopped?: string;
}

/** One step, chosen as a run would choose it now. */
export function explainStep(step: string, kind: KindDecision, ops: AgentOpsStore, cwd: string, now: number, o: { sensitive?: boolean } = {}): ExplainedStep {
  const settings = ops.settings(), catalog = ops.catalog();
  const forbidden = forbiddenProviders(cwd);
  const sensitive = o.sensitive || projectSensitive(findStandardsRoot(cwd));
  const on = ops.accounts().filter((a) => a.enabled);
  const accounts = on.filter((a) => !forbidden.includes(a.provider) && !missingKey(a, process.env));
  const passed: PassedOver[] = [...new Set(on.filter((a) => forbidden.includes(a.provider)).map((a) => a.provider))].map((p) => ({ route: p, why: FORBIDDEN }));
  const cost = (provider: string, model: string | undefined): string | null => { const e = catalog.find((m) => m.provider === provider && m.model === model); return e ? COST[e.tier] : null; };
  if (!accounts.length) return { step, kind, passed, stopped: on.length ? 'no account here may be used' : 'no account is signed in: onecrew account add' };
  const caps = capacities(ops, accounts, new Map(), now);
  const list = preferred(kind.kind, ops.home, cwd);
  if (list) {
    const walked = walk(list.routes, {
      accounts: caps, catalog, now, reservePercent: settings.reservePercent, forbidden, sensitive,
      refused: (provider, model) => { if (provider !== 'opencode' || !isFreeModel(model)) return undefined; const v = judgeOpencode(model, settings.freeModels); return v.allowed ? undefined : v.reason; },
    });
    passed.push(...walked.passed);
    if (walked.taken) {
      const { account, model, effort, route } = walked.taken;
      return { step, kind, passed, route: { provider: account.provider, account: account.id, model: model ?? null, effort: effort ?? null, cost: cost(account.provider, model), why: `${route}, on ${list.source === 'yours' ? 'your' : 'the project\'s'} list for ${list.key}` } };
    }
  }
  const paid = caps.filter((c) => c.account.provider !== 'opencode');
  const pick = pickAccount(paid.length ? paid : caps, now, { reservePercent: settings.reservePercent });
  if (pick.action !== 'run') return { step, kind, passed, stopped: pick.action === 'wait' ? `${pick.reason}: it would wait until ${new Date(pick.until).toISOString().slice(0, 16).replace('T', ' ')} UTC` : pick.reason };
  const account = accounts.find((a) => a.id === pick.accountId)!;
  const auto = selectModel({ kind: kind.kind }, catalog.filter((m) => !account.models?.length || account.models.includes(m.model)), { providers: [account.provider] });
  if (sensitive && !isLocalModel(account.provider, auto?.model)) return { step, kind, passed, stopped: `this work may not leave this machine, and no list names a local model for ${kind.kind}` };
  return { step, kind, passed, route: { provider: account.provider, account: account.id, model: auto?.model ?? null, effort: auto?.effort ?? null, cost: cost(account.provider, auto?.model), why: `${list ? 'no route on the list can run now, so the first account with room' : 'no list, so the first account with room'}${auto ? `: ${auto.reasons[0]}` : ''}` } };
}

/** The steps of a request: one, or its three stages when it is staged. */
export function explainRequest(request: string, ops: AgentOpsStore, cwd: string, now: number, o: { said?: string; staged?: boolean } = {}): ExplainedStep[] {
  if (o.staged) return STAGES.map((stage) => explainStep(stage, kindOf('', { stage }), ops, cwd, now));
  return [explainStep(request.split('\n')[0]!.slice(0, 80), kindOf(request, o.said === undefined ? {} : { said: o.said }), ops, cwd, now)];
}

/** An item and the open items it waits for, in the order they would be done. */
export function itemTree(q: Queue, id: string): Item[] {
  const out: Item[] = [];
  const seen = new Set<string>();
  const visit = (key: string): void => {
    const item = q.items[key];
    if (!item || seen.has(key)) return;
    seen.add(key);
    for (const d of item.dependsOn) if (q.items[d] && OPEN.includes(q.items[d].status)) visit(d);
    out.push(item);
  };
  visit(id);
  return out;
}

export function explainItem(q: Queue, id: string, ops: AgentOpsStore, cwd: string, now: number): ExplainedStep[] {
  if (!q.items[id]) throw new Error(`no work item ${id}; onecrew work list names them`);
  const context = (i: Item): KindContext => ({ labels: i.labels });
  return itemTree(q, id).map((i) => explainStep(`${i.id} ${i.title}`, kindOf(i.title, context(i)), ops, cwd, now, i.sensitive ? { sensitive: true } : {}));
}

export function renderExplained(steps: readonly ExplainedStep[]): string {
  const from: Record<KindDecision['source'], string> = { person: 'you said so', work: 'the work says so', rules: 'from its words', model: 'a small model', default: 'nothing says what it is' };
  return steps.flatMap((s) => [
    s.step,
    `  kind   ${s.kind.kind}: ${s.kind.source === 'person' || s.kind.source === 'default' ? from[s.kind.source] : `${from[s.kind.source]}, ${s.kind.why}`}`,
    s.route ? `  uses   ${s.route.provider} ${s.route.model ?? 'default model'}${s.route.effort ? `:${s.route.effort}` : ''} on ${s.route.account}, cost ${s.route.cost ?? 'not known'}   (${s.route.why})` : `  stops  ${s.stopped}`,
    ...s.passed.map((p) => `  passed over ${p.route}: ${p.why}`),
  ]).concat('Nothing was started. Limits and sign-ins can change before the work runs.').join('\n');
}
