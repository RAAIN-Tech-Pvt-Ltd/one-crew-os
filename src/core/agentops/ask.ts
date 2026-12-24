/** One question to the model set for a kind of work, through the same runner, limits and usage report as any other work. It gets no tools. */
import { hostname } from 'node:os';
import { LedgerStore } from '../ledger/store.ts';
import type { TaskKind } from '../routing/kinds.ts';
import { READ_ONLY_ARGS } from './review.ts';
import { runTask } from './runner.ts';
import type { AgentOpsStore } from './store.ts';

/** Answers a prompt, or throws with why no model could. */
export type Ask = (prompt: string) => Promise<string>;
export const machineName = (): string => hostname().replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 60) || 'machine';

export function askModel(cwd: string, ops: AgentOpsStore, o: { kind: TaskKind; itemId: string; title: string }): Ask {
  return async (prompt) => {
    const r = await runTask({ store: ops, ledger: new LedgerStore(ops.ledgerRoot(), machineName()) }, { prompt, cwd, itemId: o.itemId, title: o.title, signals: { kind: o.kind }, readOnly: true, argsFor: (p) => (p === 'other' || p === 'opencode' ? [] : READ_ONLY_ARGS[p]), brief: true });
    if (r.status === 'done') return r.text;
    throw new Error(r.status === 'queued' ? 'every account is at its limit' : r.reason);
  };
}
