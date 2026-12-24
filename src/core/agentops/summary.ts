/** A one-line state of the agent accounts for the live dash and `onecrew capacity`. */
import { pickAccount } from '../capacity/planner.ts';
import { readWindow } from '../capacity/window.ts';
import { capacities } from './runner.ts';
import type { AgentOpsStore } from './store.ts';

export function agentSummary(store: AgentOpsStore, now: number): string | undefined {
  const accounts = store.accounts().filter((a) => a.enabled);
  if (!accounts.length) return undefined;
  const caps = capacities(store, accounts, new Map(), now);
  const parts = caps.map((c) => {
    const r = readWindow(c.session, now);
    if (r.phase === 'unstarted') return `${c.account.id} idle`;
    const left = Math.round(r.msToReset / 60000);
    return `${c.account.id} ${r.usedPercent === undefined ? '?' : Math.round(r.usedPercent)}% ${left >= 60 ? `${Math.floor(left / 60)}h${left % 60}m` : `${left}m`}`;
  });
  const next = pickAccount(caps, now, { reservePercent: store.settings().reservePercent });
  const queued = store.queue().filter((j) => j.state === 'waiting').length;
  return `agents: ${parts.join(' | ')} | next ${next.action === 'run' ? next.accountId : next.action === 'wait' ? `wait ${new Date(next.until).toTimeString().slice(0, 5)}` : 'none'}${queued ? ` | ${queued} queued` : ''}`;
}
