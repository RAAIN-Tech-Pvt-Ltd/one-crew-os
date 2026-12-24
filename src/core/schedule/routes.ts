/**
 * Which provider, account and model does each kind of work in a job. A job names a default for all of it and may name
 * a different one for the plan, the implementation and the review, for example the plan with an Opus model on account
 * one and the implementation with a Sonnet model on any account. A part left out is chosen automatically, and the
 * routing runner still moves to the next account when one is at its limit.
 *
 * Routes are written as in `routing/route.ts`: `opus`, `claude:sonnet:high`, `@work`, `codex`.
 *
 * A stage may name several, in the order to try them, written with `|`: `opus@one|opus@two|gemini:pro@g1`. The first
 * with room does the work; at a usage limit the next one takes over, on the same provider or another. `fallback`
 * on the job adds routes every stage may fall back to. When every route is at its limit the run waits for the
 * first reset and continues by itself.
 */
import type { Stage } from '../routing/kinds.ts';
import { showRoute, type Route } from '../routing/route.ts';

/** The route of one stage: the stage's own choices over the job's defaults. */
export function routeFor(job: Routed, stage: Stage): Route {
  const first = job.routes?.[stage];
  const own = (Array.isArray(first) ? first[0] : first) ?? {};
  const provider = own.provider ?? (job.agent && job.agent !== 'any' ? job.agent : undefined);
  const account = own.account ?? job.account;
  const model = own.model ?? job.model;
  return { ...(provider ? { provider } : {}), ...(account ? { account } : {}), ...(model ? { model } : {}), ...(own.effort ? { effort: own.effort } : {}) };
}

type Routed = { agent?: string; account?: string; model?: string; routes?: Partial<Record<Stage, Route | Route[]>>; fallback?: Route[] };

/** Every route a stage may use, in the order to try them: its own, then the job's fallbacks, each over the job's defaults. */
export function routeChain(job: Routed, stage: Stage): Route[] {
  const own = job.routes?.[stage];
  const listed = own === undefined ? [] : Array.isArray(own) ? own : [own];
  const withDefaults = (r: Route): Route => {
    const provider = r.provider ?? (job.agent && job.agent !== 'any' ? job.agent : undefined);
    const account = r.account ?? job.account;
    const model = r.model ?? job.model;
    return { ...(provider ? { provider } : {}), ...(account ? { account } : {}), ...(model ? { model } : {}), ...(r.effort ? { effort: r.effort } : {}) };
  };
  const chain = [...(listed.length ? listed : [{}]), ...(job.fallback ?? [])].map(withDefaults);
  const seen = new Set<string>();
  return chain.filter((r) => { const k = showRoute(r); if (seen.has(k)) return false; seen.add(k); return true; });
}
