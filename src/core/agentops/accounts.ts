/**
 * Accounts without the bookkeeping: find the sign-ins already on this computer, and choose the one a piece of work
 * runs on. Finding looks only at which commands are installed and which folders and files exist; nothing in a sign-in
 * folder is opened.
 */
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { ACCOUNT_AGENTS, which } from '../agents/providers.ts';
import type { AgentProviderId } from '../agents/providers.ts';
import { CONFIG_DIR_ENV, envFor, missingKey } from '../capacity/accounts.ts';
import type { Account, Provider } from '../capacity/accounts.ts';
import { pickAccount } from '../capacity/planner.ts';
import { capacities } from './runner.ts';
import type { AgentOpsStore } from './store.ts';

/** A folder named like a second sign-in counts only when it holds one of these, so a tool's own folder is not taken. */
const SIGN_IN_FILES: Partial<Record<AgentProviderId, readonly string[]>> = {
  claude: ['.claude.json', '.credentials.json'],
  codex: ['auth.json', 'config.toml'],
  // Gemini CLI treats `GEMINI_CLI_HOME` as the home directory (`homedir()` in packages/core/src/utils/paths.ts) and
  // keeps its sign-in under `.gemini/` in it: `oauth_creds.json` is the OAuth credential file (packages/core/src/
  // config/storage.ts, OAUTH_FILE) and `google_accounts.json` lists the signed-in accounts (same file,
  // getGoogleAccountsPath). `settings.json` is written without a sign-in, so it does not prove one.
  gemini: [join('.gemini', 'oauth_creds.json'), join('.gemini', 'google_accounts.json')],
};

export interface FindOptions {
  env: Record<string, string | undefined>;
  existing: Account[];
  /** Also take other sign-in folders (`~/.claude-work`), not only each command's own sign-in. */
  folders: boolean;
  home?: string;
  /** Whether a command is installed (replaced in tests). */
  has?: (command: string) => Promise<boolean>;
}

const sameDir = (a: string, b: string): boolean => {
  const norm = (p: string): string => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
  return norm(a) === norm(b);
};

/** Accounts that could be added; those already registered are not returned. */
export async function findAccounts(o: FindOptions): Promise<Account[]> {
  const home = o.home ?? homedir();
  const has = o.has ?? (async (c: string) => (await which(c)) !== null);
  const found: Account[] = [];
  const all = (): Account[] => [...o.existing, ...found];
  const freeId = (wanted: string): string => {
    const base = wanted.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 36).replace(/-+$/, '');
    let id = base;
    for (let n = 2; all().some((a) => a.id === id); n++) id = `${base}-${n}`;
    return id;
  };
  for (const p of ACCOUNT_AGENTS) {
    const command = o.env[`ONECREW_AGENT_${p.id.toUpperCase()}_COMMAND`]?.trim() || p.command;
    if (!(await has(command))) continue;
    const variable = CONFIG_DIR_ENV[p.id];
    const own = (variable && o.env[variable]) || join(home, `.${p.id}`);
    const known = (dir: string): boolean => all().some((a) => a.provider === p.id && a.configDir !== undefined && sameDir(a.configDir, dir));
    if (!all().some((a) => a.provider === p.id && a.auth === 'cli-default') && !known(own)) {
      found.push({ id: freeId(p.id), provider: p.id, label: `${p.name}, its own sign-in`, auth: 'cli-default', priority: 4, enabled: true });
    }
    const markers = SIGN_IN_FILES[p.id];
    if (!o.folders || !markers) continue;
    let names: string[] = [];
    try {
      names = readdirSync(home, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      if (!name.toLowerCase().startsWith(`.${p.id}-`)) continue;
      const dir = join(home, name);
      if (sameDir(dir, own) || known(dir) || !markers.some((m) => existsSync(join(dir, m)))) continue;
      found.push({ id: freeId(name.slice(1)), provider: p.id, label: `${p.name} in ${name}`, auth: 'cli-login', configDir: dir, priority: 5, enabled: true });
    }
  }
  return found;
}

/** The provider whose accounts a tool runs on: `claude`, `codex`, `gemini` or `opencode`, and their adapters (`codex-acp`). */
export function providerOf(toolId: string): Provider | undefined {
  return [...ACCOUNT_AGENTS.map((p) => p.id), 'opencode' as const].find((id) => toolId === id || toolId.startsWith(`${id}-`));
}

export type Choice =
  | { ok: true; account?: Account; env: Record<string, string | undefined>; note?: string; limited?: { until?: number; elsewhere?: string } }
  | { ok: false; problem: string };

/**
 * The account and environment a tool runs with. `wanted` is an account id, `none` (the shell as it is) or `auto`.
 * With no registered account for the tool's provider the environment is left alone.
 */
export function chooseAccount(store: AgentOpsStore, toolId: string, wanted: string, env: Record<string, string | undefined>, now: number = Date.now()): Choice {
  const provider = providerOf(toolId);
  const registered = store.accounts();
  if (wanted === 'none') return { ok: true, env };
  if (wanted !== 'auto') {
    const named = registered.find((a) => a.id === wanted);
    if (!named || !named.enabled) return { ok: false, problem: `account ${wanted} is not registered or is disabled. List: onecrew account list` };
    if (named.provider !== provider) return { ok: false, problem: `account ${wanted} is a ${named.provider} account, which ${toolId} cannot use` };
    const missing = missingKey(named, env);
    if (missing) return { ok: false, problem: missing };
    return { ok: true, account: named, env: envFor(named, env), note: `Account: ${named.id}.` };
  }
  const mine = registered.filter((a) => a.enabled && a.provider === provider && !missingKey(a, env));
  if (!mine.length) return { ok: true, env };
  const reservePercent = store.settings().reservePercent;
  const pick = pickAccount(capacities(store, mine, new Map(), now), now, { reservePercent });
  if (pick.action === 'run') {
    const account = mine.find((a) => a.id === pick.accountId)!;
    // A single account signed in the usual way is what would happen anyway, so it is not worth a line.
    const note = mine.length > 1 || account.auth !== 'cli-default' ? `Account: ${account.id} (${pick.reason}).` : undefined;
    return { ok: true, account, env: envFor(account, env), ...(note ? { note } : {}) };
  }
  const others = registered.filter((a) => a.enabled && a.provider !== provider && a.provider !== 'other' && !missingKey(a, env));
  const spare = pickAccount(capacities(store, others, new Map(), now), now, { reservePercent });
  const spareProvider = spare.action === 'run' ? others.find((a) => a.id === spare.accountId)!.provider : undefined;
  const until = pick.action === 'wait' ? pick.until : undefined;
  // Every account of this provider is at its limit. Say so; never hand back an exhausted account as ok for a caller
  // that checks only `ok`. The caller decides: wait, take `elsewhere`, or say `until`. (`limited` remains for the
  // list views' own note; this answer is a refusal.)
  const info = { ...(until !== undefined ? { until } : {}), ...(spareProvider ? { elsewhere: spareProvider } : {}) };
  return { ok: false, problem: limitedNote(toolId, info) };
}

/** One line for a tool whose every account is at its limit. */
export function limitedNote(toolId: string, limited: { until?: number; elsewhere?: string }): string {
  const reset = limited.until ? ` The first one resets at ${new Date(limited.until).toTimeString().slice(0, 5)}.` : '';
  const other = limited.elsewhere ? ` ${limited.elsewhere} has room: onecrew agent start ${limited.elsewhere}` : '';
  return `Every ${providerOf(toolId)} account is at its limit.${reset}${other}`;
}
