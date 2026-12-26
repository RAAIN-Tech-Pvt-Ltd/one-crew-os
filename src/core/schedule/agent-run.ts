/**
 * The default way an agent job runs its agent: through the same routing runner as `dispatch`, so it uses the first
 * connected account with room, moves to the next when one is at its limit, and, when every account is at its limit,
 * says when the first window resets instead of failing. The schedule owns the waiting, so the queue job the runner
 * leaves behind is removed: it would run the prompt a second time, outside the worktree's checks.
 */
import { describeFailure } from '../agentops/failures.ts';
import type { Account } from '../capacity/accounts.ts';
import { capacities, runTask, type Deps } from '../agentops/runner.ts';
import { kindOf } from '../routing/kinds.ts';
import { readWindow } from '../capacity/window.ts';
import { PaneStore } from '../agentpane/sessions.ts';
import { PERMIT_TOOL, permitConfig } from '../agentpane/permit.ts';
import { onecrewEntry } from '../entry.ts';
import { clearPolicy, DEFAULT_APPROVAL_WAIT_MINUTES, DEFAULT_AUTONOMY, writePolicy } from './autonomy.ts';
import type { AgentSeams } from './agent-job.ts';
import { showRoute } from '../routing/route.ts';
import { routeChain } from './routes.ts';
import { recorded } from './run-record.ts';

const before0 = (ops: Deps): number => (ops.now ?? Date.now)();

/** How long a run waits after an outage before it tries again. */
export const OUTAGE_RETRY_MS = 10 * 60_000;

/** When an account's session or weekly window ends, if it is used up now. */
function exhaustedUntil(ops: Deps, accountId: string): number | undefined {
  const now = (ops.now ?? Date.now)();
  const account = ops.store.accounts().find((a) => a.id === accountId);
  if (!account) return undefined;
  const [cap] = capacities(ops.store, [account], new Map(), now);
  const ends = [cap?.session, cap?.weekly].map((w) => readWindow(w, now)).filter((r) => r.phase === 'exhausted').map((r) => now + r.msToReset);
  return ends.length ? Math.max(...ends) : undefined;
}

export function dispatchAgent(ops: Deps): AgentSeams['agent'] {
  return recorded(async (prompt, dir, _minutes, d, job, stage = 'implement') => {
    const chain = routeChain(job, stage);
    const task = `schedule:${job.id}`;
    // The approval gate: Claude Code asks this job's own policy before each tool it is not already allowed. Other
    // providers have no such gate here, so their steps are not gated; the summary says so.
    const store = new PaneStore(d.root, d.home);
    const session = `job-${job.id}-${before0(ops)}`;
    writePolicy(store, session, { autonomy: job.autonomy ?? DEFAULT_AUTONOMY, autoApprove: job.autoApprove === true, waitMinutes: job.approvalWaitMinutes ?? DEFAULT_APPROVAL_WAIT_MINUTES, readOnly: stage !== 'implement' });
    const gate = ['--mcp-config', permitConfig(store, session, onecrewEntry(), { root: d.root, ...(d.home ? { home: d.home } : {}) }), '--permission-prompt-tool', PERMIT_TOOL];
    const before = (ops.now ?? Date.now)();
    // The routes are tried in order. One at its limit hands over to the next, on the same provider or another; when
    // every one is at its limit the run waits for the earliest reset among them.
    const resets: number[] = [];
    const tried: string[] = [];
    let outcome: Awaited<ReturnType<typeof runTask>> | undefined;
    try {
      for (const route of chain) {
        // A route that names an account is the person's choice, which the runner does not second-guess: so an account
        // at its limit is skipped here, and the next route takes over.
        const until = route.account ? exhaustedUntil(ops, route.account) : undefined;
        if (until !== undefined) { tried.push(showRoute(route)); resets.push(until); continue; }
        outcome = await runTask(ops, {
          prompt, cwd: dir, account: route.account ?? 'auto', model: route.model ?? 'auto', itemId: task, decided: kindOf('', { stage }),
          ...(route.effort ? { effort: route.effort } : {}),
          ...(route.provider ? { provider: route.provider as Account['provider'] } : {}),
          ...(job.verify && stage === 'implement' ? { verify: job.verify } : {}),
          argsFor: (provider) => (provider === 'claude' ? gate : []),
          // A stage that only reads may continue on a free model when every paid account is at its limit: it runs in a
          // copy of the project, since OpenCode is not held to read-only. A stage that edits waits for the reset.
          ...(stage !== 'implement' ? { readOnly: true } : {}),
        });
        tried.push(showRoute(route));
        if (outcome.status === 'not-queued') { resets.push(outcome.until); continue; } // nothing was saved; try the next route, remember the reset
        if (outcome.status !== 'queued') break;
        ops.store.saveQueue(ops.store.queue().filter((q) => q.id !== (outcome as { jobId: string }).jobId));
        resets.push(outcome.until);
      }
    } finally { clearPolicy(store, session); }
    if (!outcome) return resets.length ? { code: 75, waitUntil: Math.min(...resets), note: `every route is at its limit (${tried.join(', ')})` } : { code: 1, note: 'no route to run on' };
    const spent = async (): Promise<number | undefined> => {
      const { records } = await ops.ledger.readAll();
      const mine = records.filter((r) => r.task === task && r.ts >= before && r.costUsd !== undefined);
      return mine.length ? mine.reduce((n, r) => n + (r.costUsd ?? 0), 0) : undefined;
    };
    // What was spent before a limit, an outage or a failure counts against the job's budget too.
    const costUsd = await spent(), paid = costUsd === undefined ? {} : { costUsd };
    if (outcome.status === 'done') return { code: 0, account: outcome.account, text: outcome.text, ...(outcome.model ? { model: outcome.model } : {}), ...paid };
    if (outcome.status === 'queued' || outcome.status === 'not-queued') return { code: 75, ...paid, waitUntil: Math.min(...resets), note: tried.length > 1 ? `every route is at its limit (${tried.join(', ')})` : 'every connected account is at its limit' };
    // The network or the provider being unreachable is not the job's failure: wait and continue, a bounded number of times.
    if (outcome.decisions.some((x) => / stopped: network/.test(x)) || (outcome.report ?? describeFailure({ text: outcome.reason, exitCode: 1, where: 'agent run' })).category === 'network') return { code: 75, ...paid, waitUntil: (ops.now ?? Date.now)() + OUTAGE_RETRY_MS, note: 'the network or the provider could not be reached' };
    return { code: 1, ...paid, note: outcome.reason };
  });
}
