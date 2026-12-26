/**
 * What each connected account has loaded and used, for the Context tab: its limits and conversation window, tokens and
 * cost, the folder variable that selects it, and the instruction files its program reads here. Only what is on disk or
 * was reported is shown; a size in tokens is an estimate of four bytes each.
 */
import { execFile } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { AgentOpsStore } from '../agentops/store.ts';
import { priceRecords } from '../ledger/claude-transcript.ts';
import { accountEnv } from './connect.ts';
import { configuredModel } from './model.ts';
import { ledgerOf, limits, spent } from './overview.ts';
import type { PaneProvider } from './adapters.ts';
import type { PaneStore } from './sessions.ts';

export interface AccountLoad { id: string; facts: [string, string][] }

const DAY = 86_400_000;
const VARIABLES = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME'];

export const bytes = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1000 ? `${(n / 1000).toFixed(1)} kB` : `${n} B`);
export const sized = (n: number): string => `${bytes(n)}, about ${n >= 4000 ? `${(n / 4000).toFixed(1)}k` : Math.ceil(n / 4)} tokens`;

/** The instruction files a program reads: those of the repository and those of the account's own folder. */
export function instructionFiles(provider: PaneProvider, root: string, env: NodeJS.ProcessEnv, home: string = homedir()): { name: string; size: number }[] {
  const rules = (dir: string): string[] => { try { return readdirSync(dir).filter((n) => n.endsWith('.md')).map((n) => join(dir, n)); } catch { return []; } };
  const paths = provider === 'claude' ? [join(root, 'CLAUDE.md'), ...rules(join(root, '.claude', 'rules')), join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'CLAUDE.md')]
    : provider === 'codex' ? [join(root, 'AGENTS.md'), join(env.CODEX_HOME || join(home, '.codex'), 'AGENTS.md')]
      : provider === 'gemini' ? [join(root, 'GEMINI.md'), join(env.GEMINI_CLI_HOME || home, '.gemini', 'GEMINI.md')]
        : [join(root, 'AGENTS.md')];
  return paths.flatMap((path) => {
    let size: number;
    try { size = statSync(path).size; } catch { return []; }
    const inside = relative(root, path);
    return [{ name: inside.startsWith('..') || inside === path ? path.replace(home, '~') : inside.replaceAll('\\', '/'), size }];
  });
}

/** The uncommitted files as the shared context lists them, read without holding the screen up. */
export function changedFiles(root: string): Promise<string> {
  return new Promise((done) => {
    execFile('git', ['-c', 'core.quotepath=false', 'status', '--porcelain'], { cwd: root, windowsHide: true, timeout: 5000 }, (err, out) => {
      const lines = err || !out.trim() ? [] : out.trimEnd().split('\n');
      done([...lines.slice(0, 30), ...(lines.length > 30 ? [`and ${lines.length - 30} more`] : [])].join('\n'));
    });
  });
}

export async function accountLoads(root: string, accounts: readonly { id: string; provider: string; plan?: string; signedOut?: boolean }[], pane: PaneStore, now = Date.now(), ops = new AgentOpsStore()): Promise<AccountLoad[]> {
  const records = priceRecords((await ledgerOf(ops).readAll()).records, ops.prices());
  const sessions = pane.list();
  return accounts.map((a) => {
    const provider = a.provider as PaneProvider;
    const env = accountEnv(a.id, process.env, ops);
    const mine = sessions.filter((s) => s.account === a.id && pane.used(s)).sort((x, y) => y.at - x.at);
    const latest = mine.find((s) => s.context?.used !== undefined);
    const { used, window } = latest?.context ?? {};
    const l = limits(ops, a.id, now);
    const since = (days: number) => spent(records.filter((r) => r.account === a.id && r.ts >= now - days * DAY));
    const known = (v: string) => (v === '?' ? 'not reported' : v);
    const files = instructionFiles(provider, root, env);
    const variables = VARIABLES.filter((v) => env[v]).map((v) => `${v}=${env[v]}`);
    return {
      id: a.id,
      facts: [
        ['program', `${provider}${a.plan ? ` · plan ${a.plan}` : ''}${a.signedOut ? ' · not signed in' : ''}`],
        ['model', mine.find((s) => s.activeModel)?.activeModel ?? configuredModel(provider, env) ?? 'not reported'],
        ['limits', `5 hours ${known(l.session)} · week ${known(l.week)}`],
        ['window', used === undefined ? 'not reported' : `${used} tokens${window ? ` of ${window} (${Math.round((used / window) * 100)}%)` : ''} in ${latest!.id}`],
        ['usage', `today ${since(1)} · 7 days ${since(7)} · 30 days ${since(30)}`],
        ['sessions', `${mine.length}`],
        ['variables', variables.join('  ') || 'none set: its default folder'],
        ['files', files.length ? `${files.length}, ${sized(files.reduce((n, f) => n + f.size, 0))}` : 'no instruction file'],
        ...files.map((f): [string, string] => ['', `${f.name}  ${bytes(f.size)}`]),
      ],
    };
  });
}
