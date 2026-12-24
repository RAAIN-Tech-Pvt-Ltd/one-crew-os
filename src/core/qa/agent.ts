/** The agent that carries out a case: a coding agent the person already has, given this run's tools and none of its own. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Account } from '../capacity/accounts.ts';
import { machineName } from '../agentops/ask.ts';
import { runTask } from '../agentops/runner.ts';
import type { AgentOpsStore } from '../agentops/store.ts';
import { LedgerStore } from '../ledger/store.ts';

export interface Carried { account?: string; model?: string; /** Why it could not work. */ problem?: string }
export type Agent = (o: { prompt: string; /** The address of the run's tools. */ server: string; itemId: string; title: string }) => Promise<Carried>;

/** Agents whose command takes a tool server for one call. */
export const CAN_CARRY: readonly Account['provider'][] = ['claude', 'codex'];
const NOT_ITS_OWN = 'Bash,Edit,MultiEdit,Write,NotebookEdit,Read,Glob,Grep,WebFetch,WebSearch,Task,Agent';

/** `config` holds the server for Claude Code, which reads it from a file; Codex takes it as settings of one call. */
export const serverArgs = (provider: Account['provider'], server: string, config: string): string[] => (provider === 'claude'
  ? ['--mcp-config', config, '--strict-mcp-config', '--allowedTools', 'mcp__qa', '--disallowedTools', NOT_ITS_OWN]
  : provider === 'codex' ? ['--sandbox', 'read-only', '-c', `mcp_servers.qa.url="${server}"`, '-c', 'mcp_servers.qa.default_tools_approval_mode="approve"', '-c', 'mcp_servers.qa.tool_timeout_sec=600'] : []);

export function taskAgent(root: string, ops: AgentOpsStore, log: (t: string) => void): Agent {
  return async (o) => {
    const own = mkdtempSync(join(tmpdir(), 'onecrew-qa-agent-')), config = join(own, 'tools.json');
    writeFileSync(config, JSON.stringify({ mcpServers: { qa: { type: 'http', url: o.server } } }), { mode: 0o600 });
    try {
      const r = await runTask({ store: ops, ledger: new LedgerStore(ops.ledgerRoot(), machineName()), log }, { prompt: o.prompt, cwd: root, itemId: o.itemId, title: o.title, signals: { kind: 'test' }, providers: CAN_CARRY, argsFor: (p) => serverArgs(p, o.server, config), brief: true });
      if (r.status === 'done') return { account: r.account, ...(r.model ? { model: r.model } : {}) };
      return { problem: r.status === 'queued' || r.status === 'not-queued' ? 'every account that can use a screen is at its limit' : r.reason };
    } finally { rmSync(own, { recursive: true, force: true }); }
  };
}
