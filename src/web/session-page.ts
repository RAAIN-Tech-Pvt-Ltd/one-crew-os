/**
 * Starting an agent session, reading its conversation and carrying it on from the Coding agents page: the same sessions,
 * accounts and turns the terminal's Agents tab uses, so one begun in either goes on in the other.
 */
import { addAccount, connectedAccounts, foundSignIns } from '../core/agentpane/connect.ts';
import { PROVIDER_NAMES, type PaneProvider } from '../core/agentpane/adapters.ts';
import { pendingApprovals } from '../core/agentpane/approvals.ts';
import { withKnown } from '../core/agentpane/identity.ts';
import { conversation } from '../core/agentpane/conversation.ts';
import { modeOf } from '../core/agentpane/handover.ts';
import { changed, type SessionChange } from '../core/agentpane/session-set.ts';
import { accountName } from '../core/agentpane/pane.ts';
import { PaneStore, type PaneSession } from '../core/agentpane/sessions.ts';
import { AgentOpsStore } from '../core/agentops/store.ts';
import { starterFor, type RunJob } from '../core/runs/start.ts';
import type { WebAction } from './server.ts';

const MOST = 20_000;
/** The rows of a conversation a page is given; an older start is left out and the page says so. */
const ROWS = 3000;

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
  const conversationOf = (s: PaneSession) => {
    const lines = [...panes().transcript(s.id, ROWS + 1), ...panes().drafted(s.id)], ask = asks(s.id);
    return {
      lines: lines.slice(-400), entries: conversation(lines.slice(-ROWS)), cut: lines.length > ROWS,
      ...(ask ? { ask: { tool: ask.tool, detail: ask.detail, ...(ask.tier ? { tier: ask.tier } : {}) } } : {}),
      waiting: panes().waitingIn(s.id),
      set: { edits: s.edits, model: s.model ?? (s.mode === 'pinned' ? 'default' : 'auto'), effort: s.effort ?? 'default', mode: modeOf(s, ops()), allowed: s.allowed ?? [] },
      ...(s.activeModel ? { model: s.activeModel } : {}), ...(s.context?.used && s.context.window ? { full: Math.min(100, Math.round((s.context.used / s.context.window) * 100)) } : {}),
    };
  };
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
        return { id: s.id, title: s.title, provider: s.provider, account: s.account, running: (await o.running()).includes(`agent:${s.id}`), asks: s.handover?.packet ? 'hand-over' : asks(s.id) ? 'tool' : null,  ...conversationOf(s) };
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
        if (b.edits === true) panes().save({ ...s, edits: true });
        await tell(find(s.id), request);
        return { said: `${s.id} is working on it`, id: s.id };
      } },
      // The same conversation with another account: it carries on there, and the one here stays as it was.
      'session-move': { run: async (b) => {
        const s = find(b.id), to = connectedAccounts(ops()).find((a) => a.id === b.account);
        if (!to || to.id === s.account) throw new Error('choose another of your connected agent accounts');
        if ((await o.running()).includes(`agent:${s.id}`)) throw new Error(`${s.id} is still answering; stop it first`);
        const made = panes().carryOn(s, to.provider as PaneSession['provider'], to.id);
        return { said: `${made.id} carries it on with ${to.id}; say what to do next`, id: made.id };
      } },
      'session-say': { run: async (b) => {
        const s = find(b.id), request = words(b.request);
        // While it answers, the message waits and is sent by itself when the reply ends.
        if ((await o.running()).includes(`agent:${s.id}`)) {
          panes().wait(s.id, request);
          // The reply may have ended just now, with nobody left to pick it up.
          if ((await o.running()).includes(`agent:${s.id}`)) return { said: 'It is sent when this reply ends' };
          const left = panes().unwait(s.id);
          if (left.length) await tell(find(s.id), left.join('\n\n'));
          return { said: `Sent to ${s.id}` };
        }
        await tell(s, [...panes().unwait(s.id), request].join('\n\n'));
        return { said: `Sent to ${s.id}` };
      } },
      // What the terminal sets with edits, /model, /thinking and /mode. A reply that is running keeps what it began with.
      'session-set': { run: async (b) => {
        const s = find(b.id), text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
        const c: SessionChange = { ...(typeof b.edits === 'boolean' ? { edits: b.edits } : {}) };
        for (const k of ['model', 'effort', 'mode'] as const) { const v = text(b[k]); if (v !== undefined) c[k] = v; }
        if (!Object.keys(c).length) throw new Error('say what to change');
        panes().save(changed(s, c));
        return { said: c.edits === undefined ? 'Saved for the next message' : c.edits ? `${s.id} may now edit files in this workspace` : `${s.id} reads only` };
      } },
      // `allow <tool>`: the refused request is asked again, so allowing is the only thing to do.
      'session-allow': { confirm: true, run: async (b) => {
        const s = find(b.id), tool = typeof b.tool === 'string' ? b.tool : '';
        const store = panes(), last = conversation(store.transcript(s.id, ROWS)), at = last.findLastIndex((e) => e.kind === 'you');
        if (!last.slice(at).some((e) => e.kind === 'problem' && e.tool === tool)) throw new Error(`${tool || 'that tool'} was not refused in the last reply`);
        const again = last[at];
        store.save(changed(s, { allow: tool }));
        if (again?.kind === 'you') await tell(find(s.id), again.text);
        return { said: `${s.id} may now use ${tool}; asking again` };
      } },
      'session-delete': { confirm: true, run: async (b) => {
        const s = find(b.id);
        if ((await o.running()).includes(`agent:${s.id}`)) throw new Error(`${s.id} is still answering; stop it first`);
        panes().remove(s.id);
        return { said: `Deleted ${s.id}` };
      } },
    },
  };
}
