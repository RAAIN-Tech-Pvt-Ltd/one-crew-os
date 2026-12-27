/**
 * The agent behind the chat. It is given the question and the text `gather` allowed, in an empty folder, and is kept from
 * everything else (`apart.ts`): what a person may not see cannot be talked out of it. On a company server only agents
 * that can be kept apart are used. On a person's own computer an agent with only a
 * read-only mode is also taken, because the disk it could read there is that person's.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { companyReady, SERVER_ARGS, serverSpawner, whyNotApart } from './apart.ts';
import { machineName } from '../agentops/ask.ts';
import { READ_ONLY_ARGS } from '../agentops/review.ts';
import type { Live } from '../agentops/providers.ts';
import { runTask, type Deps } from '../agentops/runner.ts';
import { AgentOpsStore } from '../agentops/store.ts';
import type { Provider } from '../capacity/accounts.ts';
import { LedgerStore } from '../ledger/store.ts';
import { forbiddenProviders } from '../routing/policy.ts';
import type { Effort } from '../routing/router.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';

export type Answerer = (prompt: string, live?: Live) => Promise<string>;

/** What the chat answers with; anything unset is chosen as for any other question. */
export interface ChatAgent { account?: string; model?: string; effort?: Effort }
const EFFORTS: readonly Effort[] = ['low', 'medium', 'high'];
const settingsFile = (home: string): string => join(home, 'chat', 'agent.json');
export const chatAgent = (home: string): ChatAgent => readRecord<ChatAgent>(settingsFile(home), {});

/** Agents that can be kept from what a server holds: with no tools, or as an account that opens nothing (`apart.ts`). */
export const toolFree = (p: string): boolean => SERVER_ARGS[p as Provider] !== undefined && (p !== 'codex' || whyNotApart() === undefined);

const opsOf = (home: string): AgentOpsStore => new AgentOpsStore(join(home, 'agentops'));

/** The accounts the chat may use here: on a server only those whose agent runs without tools. */
export function chatAccounts(root: string, home: string, server: boolean): { id: string; provider: Provider; label: string }[] {
  const forbidden = forbiddenProviders(root);
  return opsOf(home).accounts().filter((a) => a.enabled && a.provider !== 'other' && !forbidden.includes(a.provider) && (!server || (toolFree(a.provider) && companyReady(a)))).map((a) => ({ id: a.id, provider: a.provider, label: a.label }));
}

export function setChatAgent(root: string, home: string, next: { account?: string; model?: string; effort?: string }, server: boolean): ChatAgent {
  const account = next.account?.trim() || undefined;
  const model = next.model?.trim() || undefined;
  const effort = next.effort?.trim() || undefined;
  if (account && !chatAccounts(root, home, server).some((a) => a.id === account)) throw new Error(`${account} is not an account the chat can use here`);
  if (model && !/^[\w][\w.:/@[\]-]{0,99}$/.test(model)) throw new Error(`'${model}' is not a model name`);
  if (model && !account) throw new Error('choose the account the model runs on');
  if (effort && !EFFORTS.includes(effort as Effort)) throw new Error(`thinking is ${EFFORTS.join(', ')}`);
  const s: ChatAgent = { ...(account ? { account } : {}), ...(model ? { model } : {}), ...(effort ? { effort: effort as Effort } : {}) };
  writeJsonAtomic(settingsFile(home), s, 0o600);
  return s;
}

/** Answers with an account connected here, or undefined when none can: the caller then says so or asks another computer. */
export function answererFor(root: string, home: string, server: boolean, over: Partial<Deps> = {}): Answerer | undefined {
  const usable = chatAccounts(root, home, server);
  if (!usable.length) return undefined;
  return async (prompt, live) => {
    const set = chatAgent(home), account = usable.some((a) => a.id === set.account) ? set.account : undefined;
    return (await askApart(home, usable, server, prompt, {
      itemId: 'chat', title: 'Answer a question', signals: { kind: 'chat' }, brief: true,
      ...(account ? { account } : {}), ...(account && set.model ? { model: set.model } : {}), ...(set.effort ? { effort: set.effort } : {}),
    }, live ? { ...over, live } : over)).text;
  };
}

/** Like the answers of the chat, with what it cost where the agent says so. */
export function reporterFor(root: string, home: string, server: boolean): ((prompt: string) => Promise<{ text: string; costUsd?: number }>) | undefined {
  const usable = chatAccounts(root, home, server);
  if (!usable.length) return undefined;
  return (prompt) => {
    const set = chatAgent(home), account = usable.some((a) => a.id === set.account) ? set.account : undefined;
    return askApart(home, usable, server, prompt, { itemId: 'briefing', title: 'Write a scheduled report', signals: { kind: 'chat' }, brief: true, ...(account ? { account } : {}), ...(account && set.model ? { model: set.model } : {}) }, {});
  };
}

type About = Pick<Parameters<typeof runTask>[1], 'itemId' | 'title' | 'signals' | 'phase' | 'brief' | 'account' | 'model' | 'effort'>;

/** One question in an empty folder, to an agent that gets only what the prompt holds. */
async function askApart(home: string, usable: ReturnType<typeof chatAccounts>, server: boolean, prompt: string, about: About, over: Partial<Deps>): Promise<{ text: string; costUsd?: number }> {
  const ops = opsOf(home), cwd = mkdtempSync(join(tmpdir(), 'onecrew-chat-'));
  try {
    const r = await runTask({ store: ops, ledger: new LedgerStore(ops.ledgerRoot(), machineName()), ...(server ? { spawner: serverSpawner() } : {}), ...over }, {
      ...about, prompt, cwd, readOnly: true, providers: [...new Set(usable.map((a) => a.provider))],
      argsFor: (p) => (server || p === 'claude' ? SERVER_ARGS[p] ?? refuse(p) : p === 'other' || p === 'opencode' ? [] : READ_ONLY_ARGS[p]),
    });
    if (r.status === 'done') return { text: r.text, ...(r.costUsd !== undefined ? { costUsd: r.costUsd } : {}) };
    throw new Error(r.status === 'queued' || r.status === 'not-queued' ? `the agent is at its limit until ${new Date(r.until).toISOString().slice(0, 16).replace('T', ' ')} UTC` : r.reason);
  } finally { try { rmSync(cwd, { recursive: true, force: true }); } catch { /* the system clears its temporary folder */ } }
}

/** For an assistant on a company server: an agent with every tool off, which knows only the evidence in the prompt. */
export async function askWithoutTools(root: string, home: string, prompt: string, about: About, over: Partial<Deps> = {}): Promise<{ text: string; costUsd?: number }> {
  const usable = chatAccounts(root, home, true);
  if (!usable.length) throw new Error('no coding agent that can run without tools is signed in here');
  return askApart(home, usable, true, prompt, about, over);
}

function refuse(p: string): never { throw new Error(`${p} cannot be kept from what the server holds, so it does not work there`); }
