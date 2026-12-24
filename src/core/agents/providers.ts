/**
 * The AI coding agents onecrew supports: Claude Code, Gemini CLI and OpenAI Codex (ChatGPT sign-in). Each runs on the
 * user's own account, through the vendor's own command-line tool; onecrew never stores, proxies or resells model access.
 *
 * list.ts holds each vendor's command, sign-in command, API-key variable and the instruction
 * file the agent reads; this file derives from it. Everything else (setup, `onecrew agent`, `onecrew config set agent`, the standards kit) reads it. Starting a provider
 * for real work and its sign-in are `onecrew account` and `onecrew dispatch` (src/agentops/).
 */
import { runCapture } from '../proc.ts';
import { AGENTS } from './list.ts';

import type { Provider } from '../capacity/accounts.ts';

/** The same ids `onecrew account` uses. */
export type AgentProviderId = Exclude<Provider, 'opencode' | 'other'>;
export type AgentAuth = 'cli' | 'apikey' | 'later';

export interface AgentProvider {
  id: AgentProviderId;
  /** The product, as the user knows it. */
  name: string;
  /** Whose account it signs in to. */
  account: string;
  /** The command on PATH. `ONECREW_AGENT_<ID>_COMMAND` overrides it (tests, or a tool installed under another name). */
  command: string;
  /** What starts the vendor's own sign-in. The vendor's tool does the sign-in; onecrew only starts it. */
  signIn: string[];
  /** The variable the vendor's tool reads an API key from. onecrew only checks whether it is set, never its value. */
  keyEnv: string[];
  /** The instruction file the agent reads from the repository root. */
  instructions: string;
  /** Other names accepted on the command line. */
  aliases: string[];
  /** The vendor's own documentation, which is the source of truth for install and sign-in steps. */
  docs: string;
  install: string;
}

/** The agents onecrew keeps accounts for, derived from the one list in list.ts. */
export const ACCOUNT_AGENTS: readonly AgentProvider[] = AGENTS
  .flatMap((a) => (a.account ? [{ a, acc: a.account }] : []))
  .sort((x, y) => x.acc.order - y.acc.order)
  .map(({ a, acc }) => ({
    id: a.id as AgentProviderId, name: acc.name, account: acc.whose, command: a.command, signIn: acc.signIn,
    keyEnv: acc.keyEnv, instructions: acc.instructions, aliases: acc.aliases, docs: a.docs!, install: a.install!,
  }));

export const AGENT_IDS = ACCOUNT_AGENTS.map((p) => p.id);
export const AUTH_MODES: readonly AgentAuth[] = ['cli', 'apikey', 'later'];

export function findProvider(name: string): AgentProvider | undefined {
  const n = name.trim().toLowerCase();
  return ACCOUNT_AGENTS.find((p) => p.id === n || p.aliases.includes(n));
}

export function provider(id: AgentProviderId): AgentProvider {
  return ACCOUNT_AGENTS.find((p) => p.id === id)!;
}

export interface AgentSetting {
  provider: AgentProviderId;
  auth: AgentAuth;
}

const SETTING_HELP = `agent is <provider>, <auth> or <provider>:<auth>. Providers: ${ACCOUNT_AGENTS.map((p) => `${p.id} (${p.name}; also ${p.aliases.join(', ')})`).join('; ')}. Auth: cli (your logged-in agent CLI), apikey (your own key, read from the vendor's variable; onecrew stores none) or later`;

/**
 * Parses what `onecrew config set agent <value>` was given. A bare auth keeps the current provider, so
 * `onecrew config set agent cli` means what it always did. A key, token or anything else is refused.
 */
export function parseAgentSetting(value: string, current?: { provider?: string; auth?: string }): AgentSetting {
  const v = value.trim();
  const [a = '', b, ...rest] = v.split(':');
  if (rest.length || !a) throw new Error(SETTING_HELP);
  const currentProvider = current?.provider ? findProvider(current.provider)?.id : undefined;
  if (b === undefined) {
    if ((AUTH_MODES as readonly string[]).includes(a.toLowerCase())) return { provider: currentProvider ?? 'claude', auth: a.toLowerCase() as AgentAuth };
    const p = findProvider(a);
    if (p) return { provider: p.id, auth: (AUTH_MODES as readonly string[]).includes(current?.auth ?? '') ? current!.auth as AgentAuth : 'later' };
    throw new Error(SETTING_HELP);
  }
  const p = findProvider(a);
  const auth = b.toLowerCase();
  if (!p || !(AUTH_MODES as readonly string[]).includes(auth)) throw new Error(SETTING_HELP);
  return { provider: p.id, auth: auth as AgentAuth };
}

export function describeSetting(s: { provider?: string; auth?: string } | undefined): string {
  if (!s) return 'not chosen';
  const p = s.provider ? findProvider(s.provider) : undefined;
  const name = p?.name ?? s.provider ?? 'an agent';
  if (s.auth === 'cli') return `${name}, signed in through its own CLI`;
  if (s.auth === 'apikey') return `${name}, with your own API key${p ? ` (${p.keyEnv[0]})` : ''}`;
  return `${name}, sign-in decided later`;
}

// ---- detection ----------------------------------------------------------------------------------------------------

export interface Detected {
  id: AgentProviderId;
  name: string;
  command: string;
  /** Full path of the command, when it is on PATH. */
  path: string | null;
  version: string | null;
  /** The key variables that are set (names only). */
  keysSet: string[];
  instructions: string;
}

export function commandFor(p: AgentProvider, env: NodeJS.ProcessEnv = process.env): string {
  return env[`ONECREW_AGENT_${p.id.toUpperCase()}_COMMAND`]?.trim() || p.command;
}

export async function which(cmd: string): Promise<string | null> {
  // Generous on purpose: on a loaded machine a short limit reported installed programs as not installed.
  const r = await runCapture(process.platform === 'win32' ? 'where' : 'which', [cmd], 30_000);
  if (r.code !== 0) return null;
  const found = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // npm installs an extensionless shell script beside the .cmd shim, and `where` lists it first; Windows cannot run it.
  if (process.platform === 'win32') return found.find((f) => /\.(exe|cmd|bat|com)$/i.test(f)) ?? found[0] ?? null;
  return found[0] ?? null;
}

/** On Windows the vendor CLIs are usually npm `.cmd` shims, which Node can only start through cmd.exe. */
export function invocation(path: string, args: string[]): { file: string; args: string[] } {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(path)) return { file: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/c', path, ...args] };
  return { file: path, args };
}

export async function detect(p: AgentProvider, env: NodeJS.ProcessEnv = process.env): Promise<Detected> {
  const cmd = commandFor(p, env);
  const path = await which(cmd);
  let version: string | null = null;
  if (path) {
    const inv = invocation(path, ['--version']);
    const r = await runCapture(inv.file, inv.args, 10000);
    if (r.code === 0) version = (r.stdout || r.stderr).split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 120) ?? null;
  }
  return { id: p.id, name: p.name, command: cmd, path, version, keysSet: p.keyEnv.filter((k) => !!env[k]), instructions: p.instructions };
}

export function detectAll(env: NodeJS.ProcessEnv = process.env): Promise<Detected[]> {
  return Promise.all(ACCOUNT_AGENTS.map((p) => detect(p, env)));
}
