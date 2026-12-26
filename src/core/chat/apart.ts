/**
 * The company's own agent accounts on a company server, and how each is kept from what the server holds. Claude Code is
 * started with no tools at all. Codex keeps a tool that runs code whatever its settings say, so it is started as a
 * system account of its own that can open nothing of the server's: not the company's records, the copies of
 * repositories, another person's home or a sign-in. It knows what the prompt holds and no more.
 */
import { execFile, spawnSync } from 'node:child_process';
import { chmodSync, chownSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { nodeSpawner, type Spawner } from '../agentops/providers.ts';
import type { AgentOpsStore } from '../agentops/store.ts';
import type { Account, Provider } from '../capacity/accounts.ts';
import type { Reader } from '../documents/text.ts';
import { accountSignInFound } from '../agentpane/signed-in.ts';

/** Below every member's number, and never given to a person. */
export const APART_UID = 19_999;
const USER = 'crewagent';
const OFF = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'browser_use', 'computer_use', 'in_app_browser', 'image_generation', 'multi_agent', 'code_mode_host', 'hooks'];
/** What each agent is started with on a server; one that is not here cannot be kept apart, so it is not used there. */
export const SERVER_ARGS: Partial<Record<Provider, string[]>> = {
  claude: ['--tools', '', '--strict-mcp-config', '--disable-slash-commands'],
  codex: ['--skip-git-repo-check', '--sandbox', 'read-only', ...OFF.flatMap((f) => ['-c', `features.${f}=false`]), '-c', 'web_search="disabled"'],
};
export const COMPANY_AGENTS = [{ provider: 'claude', name: 'Claude Code' }, { provider: 'codex', name: 'Codex' }] as const;
export type CompanyAgent = (typeof COMPANY_AGENTS)[number]['provider'];

/** Why Codex cannot be used here: it needs an account of its own, which only Linux started as root can give. */
export const whyNotApart = (platform: NodeJS.Platform = process.platform, uid = process.getuid?.()): string | undefined => (platform === 'linux' && uid === 0 ? undefined : 'Codex needs a server on Linux that is started as root, so that it can run as an account that opens nothing here');

const drop = (command: string, args: string[]): string[] => [`--reuid=${APART_UID}`, `--regid=${APART_UID}`, '--clear-groups', '--no-new-privs', '--', command, ...args];
const envOf = (dir: string, path = process.env.PATH ?? ''): Record<string, string> => ({ PATH: path, LANG: process.env.LANG ?? 'C.UTF-8', TERM: 'xterm-256color', HOME: dir, USER, LOGNAME: USER, CODEX_HOME: dir });

/** Starts Codex as its own account, with none of the server's environment; every other agent as always. */
export const serverSpawner = (next: Spawner = nodeSpawner): Spawner => (cmd, args, o) => {
  if (cmd !== 'codex') return next(cmd, args, o);
  const why = whyNotApart(), dir = o.env.CODEX_HOME;
  if (why || !dir) return Promise.resolve({ code: 1, stdout: '', stderr: why ?? 'Codex has no folder of its own here' });
  chownSync(o.cwd, APART_UID, APART_UID);
  return next('setpriv', drop(cmd, args), { ...o, env: envOf(dir, o.env.PATH) });
};

/** Reads a file someone else wrote with a program that, on a server, can open that file and nothing else there. */
export const apartReader: Reader = (command, args, file) => {
  const alone = whyNotApart() === undefined;
  if (alone) { chownSync(dirname(file), APART_UID, APART_UID); chownSync(file, APART_UID, APART_UID); }
  return new Promise((resolve, reject) => {
    execFile(alone ? 'setpriv' : command, alone ? drop(command, args) : args, { timeout: 20_000, killSignal: 'SIGKILL', maxBuffer: 20 * 1024 * 1024, windowsHide: true, encoding: 'utf8', ...(alone ? { env: { PATH: process.env.PATH ?? '', LANG: 'C.UTF-8' } } : {}) },
      (e, stdout) => { const code = (e as { code?: unknown } | null)?.code; if (code === 'ENOENT') reject(e); else resolve({ code: e ? (typeof code === 'number' ? code : 1) : 0, stdout }); });
  });
};

/** The id a new account of the company gets: `chat` was the first Claude Code account, so it keeps its name. */
export function nextAccountId(all: readonly Pick<Account, 'id'>[], provider: CompanyAgent): string {
  const base = provider === 'claude' ? 'chat' : `chat-${provider}`;
  for (let n = 1; ; n++) { const id = n === 1 ? base : `${base}-${n}`; if (!all.some((a) => a.id === id)) return id; }
}
export const companyAgentOf = (id: string): CompanyAgent | undefined => (/^chat(-[2-9])?$/.test(id) ? 'claude' : /^chat-codex(-[2-9])?$/.test(id) ? 'codex' : undefined);

/** Signs a company account in; it is made now, so one that nobody signed in never exists. `people` holds the homes that are closed to each other. */
export function companySignIn(id: string, store: AgentOpsStore, people: string, add: (provider: string, id: string, store: AgentOpsStore) => Account): { command: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string } {
  const provider = companyAgentOf(id);
  if (!provider) throw new Error('that is not an account of the company');
  let a = store.accounts().find((x) => x.id === id);
  if (provider === 'claude') { a ??= add('claude', id, store); return { command: 'claude', args: ['auth', 'login'], env: { ...process.env, CLAUDE_CONFIG_DIR: a.configDir }, cwd: a.configDir! }; }
  const why = whyNotApart();
  if (why) throw new Error(why);
  const home = join(people, String(APART_UID)), dir = join(home, id);
  if (spawnSync('id', ['-u', USER]).status !== 0) {
    const r = spawnSync('useradd', ['--uid', String(APART_UID), '--home-dir', home, '--no-create-home', '--shell', '/usr/sbin/nologin', USER], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`an account for Codex could not be made: ${(r.stderr ?? '').trim()}`);
  }
  mkdirSync(people, { recursive: true });
  chmodSync(people, 0o711);
  mkdirSync(dir, { recursive: true });
  for (const d of [home, dir]) { chmodSync(d, 0o700); chownSync(d, APART_UID, APART_UID); }
  if (!a) { a = add('codex', id, store); }
  if (a.configDir !== dir) store.saveAccounts(store.accounts().map((x) => (x.id === id ? { ...x, configDir: dir } : x)));
  return { command: 'setpriv', args: drop('codex', ['login', '--device-auth']), env: envOf(dir), cwd: dir };
}

/** Whether a company account can be used: the first Claude Code account answers for itself, any other by its sign-in file. */
export const companyReady = (a: Account): boolean => a.auth !== 'cli-login' || a.id === 'chat' || !a.configDir || (a.provider !== 'claude' && a.provider !== 'codex')
  || accountSignInFound(a.provider, { env: a.provider === 'claude' ? { CLAUDE_CONFIG_DIR: a.configDir } : { CODEX_HOME: a.configDir }, home: dirname(a.configDir) });
