/**
 * The chat and the Company server page on a person's own computer. The chat is `ChatService`, as `onecrew chat` uses it;
 * the page connects this computer to the company's server, as `onecrew host connect` does.
 */
import { chatAccounts, chatAgent, setChatAgent } from '../core/chat/agent.ts';
import { askerHere } from '../core/chat/cli.ts';
import { ChatService } from '../core/chat/service.ts';
import { ServerConnection } from '../core/host/relay.ts';
import { allows, setAllows } from '../core/host/remote-runs.ts';
import type { Corpus } from '../core/knowledge/scope.ts';
import { AgentOpsStore } from '../core/agentops/store.ts';
import { originRepo } from '../core/knowledge/scope.ts';
import { repoRoot } from '../core/repo/api.ts';
import { handHere } from '../core/results/here.ts';
import { readSettings } from '../core/roles/pack.ts';
import { readSchedule } from '../core/schedule/file.ts';
import { join } from 'node:path';
import { minePageApi, modelsOf } from './mine-page.ts';
import type { WebAction } from './server.ts';

const WHO_MS = 10 * 60_000;

export function chatPageApi(o: { root: string; home: string; companions: () => Corpus[]; chat?: ChatService; connection?: ServerConnection; asker?: () => string | undefined }): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  const chat = o.chat ?? new ChatService({ root: o.root, home: o.home, get repos() { return o.companions(); } });
  const connection = o.connection ?? new ServerConnection(o.home);
  // GitHub is asked who this is, which takes a second, so the answer is kept for a few minutes.
  let asker: { id: string | undefined; at: number } | undefined;
  const who = (): string | undefined => { if (!asker || Date.now() - asker.at > WHO_MS) asker = { id: (o.asker ?? (() => askerHere(o.root)))(), at: Date.now() }; return asker.id; };
  const word = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const mine = minePageApi({
    root: o.root, home: o.home, who, chat, reads: true,
    jobs: () => { try { return readSchedule(repoRoot(o.root)).jobs.map((j) => j.id); } catch { return []; } },
    repos: () => { try { return [...new Set([...(readSettings(o.root).repositories ?? []), ...[originRepo(o.root)].filter((r): r is string => !!r)])]; } catch { return []; } },
    send: (r, to) => handHere(o.root, r, to, { home: o.home }),
  });
  return {
    endpoints: {
      chat: () => ({ messages: chat.view(who()), ready: chat.agent() !== undefined, answers: 'computer', assistants: chat.assistants() }),
      ...mine.endpoints,
      server: () => ({ mode: 'computer', connection: connection.view(), allows: allows(o.home), chat: { ...chatAgent(o.home), accounts: chatAccounts(o.root, o.home, false) }, models: modelsOf(new AgentOpsStore(join(o.home, 'agentops'))) }),
    },
    actions: {
      ...mine.actions,
      'chat-ask': { run: (b) => { const r = chat.ask(who(), b.question, word(b.as) || undefined); void r.done; return { id: r.id, state: r.state }; } },
      'chat-clear': { run: () => { chat.clear(who()); return { said: 'The conversation is cleared.' }; } },
      'server-chat-agent': { run: (b) => {
        const s = setChatAgent(o.root, o.home, { account: word(b.account), model: word(b.model), effort: word(b.effort) }, false);
        return { said: s.account ? `The chat answers with ${s.account}.` : 'The chat uses whichever connected account has room.' };
      } },
      'server-connect': { run: async (b) => ({ said: (await connection.connect(word(b.url))).code }) },
      'server-runs': { confirm: true, run: (b) => ({ said: setAllows(o.home, word(b.allows)) }) },
      'server-disconnect': { confirm: true, run: async () => { await connection.disconnect(); return { said: 'This computer is no longer connected.' }; } },
    },
  };
}
