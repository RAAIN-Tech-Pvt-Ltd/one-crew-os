/**
 * Adding and signing in coding agent accounts from the product. Each added account gets its own settings folder, named
 * to the provider's unmodified program by that program's own variable, so accounts never share or overwrite a sign-in.
 * The sign-in itself happens in the provider's program; onecrew stores no credential and reads none.
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AgentOpsStore } from '../agentops/store.ts';
import { ACCOUNT_AGENTS, which } from '../agents/providers.ts';
import { allTools, findTool } from '../agents/tools.ts';
import { envFor, validateAccount } from '../capacity/accounts.ts';
import type { Account } from '../capacity/accounts.ts';
import { PANE_PROVIDERS, PROVIDER_NAMES, type PaneProvider } from './adapters.ts';
import { signedIn } from './signed-in.ts';

export interface Connected { id: string; provider: string; own?: boolean }

/** The accounts the person chose to use here. A sign-in that is only found on the computer is not one of them. */
export function connectedAccounts(store: AgentOpsStore = new AgentOpsStore()): Connected[] {
  return store.accounts().filter((a) => a.enabled && (PANE_PROVIDERS as string[]).includes(a.provider)).map((a) => ({ id: a.id, provider: a.provider, ...(a.auth === 'cli-default' ? { own: true } : {}) }));
}

export interface FindSignIns { store?: AgentOpsStore; env?: NodeJS.ProcessEnv; home?: string; has?: (command: string) => Promise<boolean> }

/**
 * Coding agents already signed in on this computer that the person has not chosen yet, to be offered and never used by
 * themselves. Only whether a program is installed and a sign-in file exists is looked at.
 */
export async function foundSignIns(o: FindSignIns = {}): Promise<PaneProvider[]> {
  const env = o.env ?? process.env;
  const has = o.has ?? (async (c: string) => (await which(c)) !== null);
  const chosen = (o.store ?? new AgentOpsStore()).accounts();
  const found = await Promise.all(PANE_PROVIDERS.map(async (p) => {
    if (chosen.some((a) => a.provider === p && a.auth === 'cli-default')) return null;
    if (!signedIn(p, { env, ...(o.home ? { home: o.home } : {}) })) return null;
    return await has(env[`ONECREW_AGENT_${p.toUpperCase()}_COMMAND`]?.trim() || findTool(p)?.command || p) ? p : null;
  }));
  return found.filter((p): p is PaneProvider => p !== null);
}

/** What to say when work needs a coding agent account and none was chosen. */
export async function noAccountYet(o: FindSignIns = {}): Promise<string> {
  const found = await foundSignIns(o);
  return found.length
    ? `no coding agent account is chosen yet. Signed in on this computer: ${found.map((p) => PROVIDER_NAMES[p]).join(', ')}. To use one: onecrew account add ${found[0]} --here`
    : 'no coding agent account yet. Add one: onecrew account add work --provider claude|codex|gemini|opencode, then onecrew account login work';
}

/**
 * Adds an account: with `here`, the sign-in already on this computer, used as it is; otherwise one with a folder and a
 * sign-in of its own. No credential is read or stored either way.
 */
export function addAccount(provider: string, name: string | undefined, store: AgentOpsStore = new AgentOpsStore(), here = false): Account {
  const p = provider.toLowerCase() as PaneProvider;
  const tool = findTool(p);
  if (!PANE_PROVIDERS.includes(p) && tool) throw new Error(`${tool.name} has no account tab yet: it keeps its own sign-ins, and opens with: agent start ${tool.id}`);
  if (!PANE_PROVIDERS.includes(p)) throw new Error(`which provider? account add ${PANE_PROVIDERS.join('|')} [name]`);
  const list = store.accounts();
  if (here) {
    const had = list.find((a) => a.provider === p && a.auth === 'cli-default');
    if (had) { if (!had.enabled) store.saveAccounts(list.map((a) => (a === had ? { ...a, enabled: true } : a))); return { ...had, enabled: true }; }
    if (list.some((a) => a.id === p)) throw new Error(`account ${p} already exists; remove it first: account remove ${p}`);
    const account: Account = { id: p, provider: p, label: `${PROVIDER_NAMES[p]}, the sign-in on this computer`, auth: 'cli-default', priority: 4, enabled: true };
    store.saveAccounts([...list, account]);
    return account;
  }
  // The provider's bare name is this computer's own sign-in, so an account with its own folder never takes it.
  let id = (name ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36);
  if (id === p) throw new Error(`${p} names this computer's own sign-in (account add ${p} --here uses that); choose another name`);
  if (id && list.some((a) => a.id === id)) throw new Error(`account ${id} already exists; choose another name`);
  if (!id) for (let n = 2; !id; n++) if (!list.some((a) => a.id === `${p}-${n}`)) id = `${p}-${n}`;
  const dir = resolve(join(store.home, 'logins', id));
  mkdirSync(dir, { recursive: true });
  const account: Account = { id, provider: p, label: id, auth: 'cli-login', configDir: dir, priority: 5, enabled: true };
  const problems = validateAccount(account);
  if (problems.length) throw new Error(problems.join('; '));
  store.saveAccounts([...list, account]);
  return account;
}

/** The environment an account's program runs with; the shell as it is for a program's own sign-in. */
export function accountEnv(id: string, env: NodeJS.ProcessEnv = process.env, store: AgentOpsStore = new AgentOpsStore()): NodeJS.ProcessEnv {
  const a = store.accounts().find((x) => x.id === id);
  return a ? envFor(a, env) as NodeJS.ProcessEnv : env;
}

/** What the provider's program is started with to sign in. */
export function signInArgs(provider: string): string[] {
  const p = ACCOUNT_AGENTS.find((x) => x.id === provider);
  if (provider === 'claude') return ['/login'];
  return p?.signIn ?? [];
}

export interface Choice { id: string; name: string; adds: boolean; note: string }

/** Every coding agent a person can pick when adding an account: those that can hold another sign-in first. */
export function addChoices(tools: readonly { id: string; name: string; command: string }[] = allTools()): Choice[] {
  return tools.map((t): Choice => {
    if ((PANE_PROVIDERS as string[]).includes(t.id)) return { id: t.id, name: t.name, adds: true, note: 'adds an account with its own sign-in' };
    return { id: t.id, name: t.name, adds: false, note: `${t.name} keeps its own sign-ins and has no tab on Agents yet. Once signed in: agent start ${t.id}` };
  }).sort((a, b) => Number(b.adds) - Number(a.adds));
}

/** What was typed at the choice: its number, its id or its name. */
export function pickChoice(typed: string, choices: readonly Choice[]): Choice | undefined {
  const t = typed.trim().toLowerCase();
  if (!t || t === '0') return undefined;
  return /^\d+$/.test(t) ? choices[Number(t) - 1] : choices.find((c) => c.id === t || c.name.toLowerCase() === t);
}

/** The two ways to add a provider whose sign-in is already on this computer. */
export const HERE_LINES = (provider: PaneProvider, who?: string): string[] => [
  `${PROVIDER_NAMES[provider]} is already signed in on this computer${who ? ` as ${who}` : ''}. Which account should OneCrew OS use?`,
  ' 1. the sign-in already on this computer',
  ' 2. another account, with a sign-in of its own',
];

/** The lines that offer the choices: every one numbered, two to a row so the whole list fits the message area. */
export function choiceLines(choices: readonly Choice[]): string[] {
  const cell = (c: Choice, i: number) => `${String(i + 1).padStart(2)}. ${c.name}${c.adds ? ' *' : ''}`;
  const half = Math.ceil(choices.length / 2);
  return [
    'Add a coding agent account. Which provider?   (* gets its own tab on Agents)',
    ...choices.slice(0, half).map((c, i) => `${cell(c, i).padEnd(34)}${choices[i + half] ? cell(choices[i + half]!, i + half) : ''}`),
  ];
}

/** The window a program's sign-in runs in, for those the Agents tab cannot hold. */
export function signInWindow(command: string, args: readonly string[], platform: NodeJS.Platform = process.platform): { cmd: string; args: string[] } {
  // Catalogue and added tools name a program; anything a shell would read differently is refused.
  if (![command, ...args].every((w) => /^[\w.-]+$/.test(w))) throw new Error(`${command} cannot be started from here; run it in your own terminal`);
  const line = [command, ...args].join(' ');
  if (platform === 'win32') return { cmd: 'cmd.exe', args: ['/d', '/c', 'start', '""', 'cmd', '/k', command, ...args] };
  if (platform === 'darwin') return { cmd: 'osascript', args: ['-e', `tell application "Terminal" to do script "${line}"`] };
  return { cmd: 'x-terminal-emulator', args: ['-e', line] };
}

/** Opens a program's sign-in in a window of its own, after the person said yes. */
export async function openSignIn(id: string, find: (command: string) => Promise<string | null> = which, start = (cmd: string, args: string[]) => { const c = spawn(cmd, args, { detached: true, stdio: 'ignore' }); c.on('error', () => undefined); c.unref(); }): Promise<string> {
  const tool = findTool(id);
  if (!tool) return `no coding agent '${id}'`;
  if (!(await find(tool.command))) return `${tool.name} is not installed. Install it with: ${tool.install}`;
  const w = signInWindow(tool.command, tool.id === 'opencode' ? ['auth', 'login'] : []);
  start(w.cmd, w.args);
  return `${tool.name}'s sign-in opened in a new window; this one stays. When signed in: agent start ${tool.id}`;
}

export const SAME_TERMS_NOTE = 'Each account keeps its own sign-in folder. Whether you may use several accounts is set by each provider\'s terms; onecrew cannot promise an account will not be limited or closed.';
