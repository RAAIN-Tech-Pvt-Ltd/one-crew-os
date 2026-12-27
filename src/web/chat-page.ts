/**
 * The chat and the Company server page on a person's own computer. The chat is `ChatService`, as `onecrew chat` uses it;
 * the page connects this computer to the company's server, as `onecrew host connect` does.
 */
import { setConversations, setSync, syncLine, syncView } from '../core/host/sync.ts';
import { chatAccounts, chatAgent, setChatAgent } from '../core/chat/agent.ts';
import { askerHere } from '../core/chat/cli.ts';
import { ChatService } from '../core/chat/service.ts';
import { ghAsync } from '../core/host/github-work.ts';
import { ServerConnection } from '../core/host/relay.ts';
import { allows, setAllows } from '../core/host/remote-runs.ts';
import type { Corpus } from '../core/knowledge/scope.ts';
import { AgentOpsStore } from '../core/agentops/store.ts';
import { originRepo } from '../core/knowledge/scope.ts';
import { repoRoot } from '../core/repo/api.ts';
import { handHere } from '../core/results/here.ts';
import { readSettings } from '../core/roles/pack.ts';
import { readSchedule } from '../core/schedule/file.ts';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { dayApi } from './day-api.ts';
import { minePageApi, modelsOf } from './mine-page.ts';
import { chatApi } from './chat-api.ts';
import type { WebAction } from './server.ts';

const WHO_MS = 10 * 60_000;

/** Asked of the GitHub CLI itself, which knows without the network. */
function signedOutOfGitHub(): string | undefined {
  const r = spawnSync('gh', ['auth', 'token', '--hostname', 'github.com'], { windowsHide: true, timeout: 10_000 });
  if (r.error) return 'The GitHub CLI (gh) is not installed on this computer. Install it from cli.github.com, then sign in with: gh auth login';
  return r.status === 0 ? undefined : 'This computer is not signed in to GitHub. In a terminal, type: gh auth login';
}

export function chatPageApi(o: { root: string; home: string; companions: () => Corpus[]; chat?: ChatService; connection?: ServerConnection; asker?: () => string | undefined }): { endpoints: Record<string, (q: URLSearchParams) => unknown>; actions: Record<string, WebAction> } {
  const chat = o.chat ?? new ChatService({ root: o.root, home: o.home, gh: ghAsync, get repos() { return o.companions(); } });
  const connection = o.connection ?? new ServerConnection(o.home);
  // GitHub is asked who this is, which takes a second, so the answer is kept for a few minutes.
  let asker: { id: string | undefined; at: number } | undefined;
  const who = (): string | undefined => { if (!asker || Date.now() - asker.at > WHO_MS) asker = { id: (o.asker ?? (() => askerHere(o.root)))(), at: Date.now() }; return asker.id; };
  const word = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const talk = chatApi(chat, who);
  const mine = minePageApi({
    root: o.root, home: o.home, who, chat, reads: true,
    jobs: () => { try { return readSchedule(repoRoot(o.root)).jobs.map((j) => j.id); } catch { return []; } },
    repos: () => { try { return [...new Set([...(readSettings(o.root).repositories ?? []), ...[originRepo(o.root)].filter((r): r is string => !!r)])]; } catch { return []; } },
    github: signedOutOfGitHub,
    send: (r, to) => handHere(o.root, r, to, { home: o.home }),
  });
  const day = dayApi({ root: o.root, home: o.home });
  return {
    endpoints: {
      ...day.endpoints,
      chat: (q) => ({ ...talk.read(q), ready: chat.agent() !== undefined, answers: 'computer' }),
      'chat-follow': talk.follow,
      'chat-source': talk.source,
      ...mine.endpoints,
      server: () => ({ mode: 'computer', connection: connection.view(), sync: { ...syncView(o.home), said: syncLine(syncView(o.home)) }, allows: allows(o.home), chat: { ...chatAgent(o.home), accounts: chatAccounts(o.root, o.home, false) }, models: modelsOf(new AgentOpsStore(join(o.home, 'agentops'))) }),
    },
    actions: {
      ...day.actions,
      ...mine.actions,
      ...talk.actions,
      'server-chat-agent': { run: (b) => {
        const s = setChatAgent(o.root, o.home, { account: word(b.account), model: word(b.model), effort: word(b.effort) }, false);
        return { said: s.account ? `The chat answers with ${s.account}.` : 'The chat uses whichever connected account has room.' };
      } },
      'server-connect': { run: async (b) => ({ said: (await connection.connect(word(b.url))).code }) },
      'server-sync': { run: (b) => {
        if (typeof b.on !== 'boolean') throw new Error('on is true or false');
        return { said: b.what === 'conversations' ? setConversations(o.home, b.on) : setSync(o.home, b.on) };
      } },
      'server-runs': { confirm: true, run: (b) => ({ said: setAllows(o.home, word(b.allows)) }) },
      'server-disconnect': { confirm: true, run: async () => { await connection.disconnect(); return { said: 'This computer is no longer connected.' }; } },
    },
  };
}
