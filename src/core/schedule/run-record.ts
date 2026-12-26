/**
 * An automation's agent step in the run list, marked with its job, so `runs` shows what ran beside the sessions people
 * started. The record follows the step's answer: done, waiting for a limit, or failed.
 */
import { kindOf } from '../routing/kinds.ts';
import { RunStore } from '../runs/store.ts';
import { findWorkspaceRoot } from '../workspace.ts';
import type { AgentSeams } from './agent-job.ts';
import { routeChain } from './routes.ts';

type AgentStep = AgentSeams['agent'];

export function recorded(step: AgentStep): AgentStep {
  return async (prompt, dir, minutes, d, job, stage = 'implement', extra) => {
    let store: RunStore | undefined;
    let id: string | undefined;
    const note = (f: () => void): void => {
      // The record is a report about the run; losing it must not lose the run.
      try { f(); } catch (err) { console.error(`! this automation run could not be recorded: ${(err as Error).message}`); }
    };
    note(() => {
      store = new RunStore(findWorkspaceRoot(d.root) ?? d.root, d.home);
      const route = routeChain(job, stage)[0];
      id = store.create({ session: `job:${job.id}`, job: job.id, provider: route?.provider ?? 'any', account: route?.account ?? 'auto', dir, request: `automation ${job.id}: ${stage}`, pid: process.pid, decided: kindOf('', { stage }) }).id;
      store.move(id, 'UNDERSTANDING');
    });
    let result: Awaited<ReturnType<AgentStep>> | undefined;
    try {
      result = await step(prompt, dir, minutes, d, job, stage, extra);
      return result;
    } finally {
      note(() => {
        if (!store || !id) return;
        if (result?.account || result?.costUsd !== undefined) store.patch(id, { ...(result.account ? { account: result.account } : {}), ...(result.costUsd === undefined ? {} : { costUsd: result.costUsd }) });
        if (result?.waitUntil !== undefined) store.move(id, 'BLOCKED', result.note ?? 'waiting for a limit to reset');
        else store.finish(id, result?.code === 0, result?.text ?? result?.note ?? '', false);
      });
    }
  };
}
