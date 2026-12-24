/**
 * Starting an agent session, reading its conversation and carrying it on from the Coding agents page: the same sessions,
 * accounts and turns the terminal's Agents tab uses, so one begun in either goes on in the other.
 */
import { addAccount, connectedAccounts, foundSignIns } from '../core/agentpane/connect.ts';
import { PROVIDER_NAMES, type PaneProvider } from '../core/agentpane/adapters.ts';
import { pendingApprovals } from '../core/agentpane/approvals.ts';
import { withKnown } from '../core/agentpane/identity.ts';
import { accountName } from '../core/agentpane/pane.ts';
import { PaneStore, type PaneSession } from '../core/agentpane/sessions.ts';
import { AgentOpsStore } from '../core/agentops/store.ts';
import { starterFor, type RunJob } from '../core/runs/start.ts';
import type { WebAction } from './server.ts';

const MOST = 20_000;

export function sessionPageApi(o: { root: string; run: RunJob; running: () => Promise<string[]>; home?: string; ops?: () => AgentOpsStore; /** Replaced in tests. */ found?: () => Promise<PaneProvider[]> }): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  const panes = (): PaneStore => new PaneStore(o.root, o.home);
  const ops = o.ops ?? (() => new AgentOpsStore());
  const found = o.found ?? (() => foundSignIns({ store: ops() }));
  const send = starterFor(o.root, o.run, o.home);
  /** Two clicks at once must not write over each other's waiting request. */
  const sending = new Set<string>();
  const words = (v: unknown): string => {
    if (typeof v !== 'string' || !v.trim()) throw new Error('say what to do');
    if (v.length > MOST) throw new Error(`a request is at most ${MOST} characters`);
    return v.trim();
  };
  const find = (id: unknown): PaneSession => { const s = panes().list().find((x) => x.id === id); if (!s) throw new Error(`no session ${String(id ?? '')}`); return s; };
  const asks = (id: string) => pendingApprovals(panes()).find((a) => a.session === id);
  const tell = async (s: PaneSession, request: string): Promise<void> => {
    if (sending.has(s.id)) throw new Error(`${s.id} is still answering; stop it first, or wait`);
    sending.add(s.id);
    try {
      if ((await o.running()).includes(`agent:${s.id}`)) throw new Error(`${s.id} is still answering; stop it first, or wait`);
      if (asks(s.id)) throw new Error(`${s.id} waits for your yes or no first`);
      const store = panes();
      store.save({ ...s, at: Date.now() });
      try { await send(s.id, request); } catch (e) { store.say(s.id, [`-- failed: ${(e as Error).message}`]); throw e; }
    } finally { sending.delete(s.id); }
  };
  return {
    endpoints: {
      'agent-accounts': async () => {
        const store = ops(), all = withKnown(connectedAccounts(store)), chosen = store.settings().defaultAccount ?? panes().layout()?.account;
        return { accounts: all.map((a) => ({ id: a.id, name: accountName(a), signedOut: a.signedOut === true })), chosen: all.some((a) => a.id === chosen) ? chosen : all[0]?.id, found: (await found()).map((p) => ({ id: p, name: PROVIDER_NAMES[p] })) };
      },
      'session-log': async (q) => {
        const s = find(q.get('id'));
        return { id: s.id, title: s.title, provider: s.provider, account: s.account, running: (await o.running()).includes(`agent:${s.id}`), asks: s.handover?.packet ? 'hand-over' : asks(s.id) ? 'tool' : null, lines: panes().transcript(s.id) };
      },
    },
    actions: {
      // `account add <agent> --here`: a sign-in already on this computer is used only once the person chooses it.
      'account-use': { run: async (b) => {
        const p = (await found()).find((x) => x === b.provider);
        if (!p) throw new Error('no such sign-in was found on this computer');
        return { said: `${PROVIDER_NAMES[p]} is connected`, id: addAccount(p, undefined, ops(), true).id };
      } },
      'session-start': { run: async (b) => {
        const request = words(b.request), account = connectedAccounts(ops()).find((a) => a.id === b.account);
        if (!account) throw new Error('choose one of your connected agent accounts');
        const s = panes().create(account.provider as PaneSession['provider'], account.id);
        await tell(s, request);
        return { said: `${s.id} is working on it`, id: s.id };
      } },
      'session-say': { run: async (b) => { const s = find(b.id); await tell(s, words(b.request)); return { said: `Sent to ${s.id}` }; } },
    },
  };
}
