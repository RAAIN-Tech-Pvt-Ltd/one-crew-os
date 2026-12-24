/**
 * Agent accounts as onecrew sees them. An account is a place the official provider CLI is already signed in (its own
 * configuration directory) or an API key held in a named secret. onecrew never stores, copies or proxies a login: it
 * starts the unmodified provider CLI with the account's environment, which is the use the providers' terms describe.
 */
import type { AccountId } from '../agents/list.ts';
import { join } from 'node:path';

export type Provider = AccountId | 'other';
/** cli-default: the provider command's own sign-in, used as it is. cli-login: a separate folder. api-key: a named key. */
export type AuthKind = 'cli-default' | 'cli-login' | 'api-key';

export interface Account {
  id: string;
  provider: Provider;
  label: string;
  auth: AuthKind;
  /** Directory the provider CLI keeps its login and history in (cli-login). */
  configDir?: string;
  /** Name of the environment variable or secret that holds the key (api-key). Never the key. */
  secretRef?: string;
  /** Lower runs first among equally suitable accounts. */
  priority: number;
  enabled: boolean;
  /** The plan in the provider's words, for display only. */
  plan?: string;
  /** Models this account can run, by the alias the provider CLI accepts. Empty means the provider default. */
  models?: string[];
}

/** The environment variable that selects a provider CLI's configuration directory. */
export const CONFIG_DIR_ENV: Record<Provider, string | undefined> = {
  claude: 'CLAUDE_CONFIG_DIR',
  codex: 'CODEX_HOME',
  gemini: 'GEMINI_CLI_HOME',
  opencode: 'XDG_DATA_HOME',
  other: undefined,
};

/** A program that keeps its sign-in through more than one folder variable: each is given a folder inside the account's. */
const ALSO: Partial<Record<Provider, Record<string, string>>> = { opencode: { XDG_STATE_HOME: 'state' } };

const SECRETISH = /(sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY)/;

/** Problems that make an account unusable or unsafe to record; empty when it is fine. */
export function validateAccount(a: Account): string[] {
  const problems: string[] = [];
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(a.id)) problems.push('id must be lowercase letters, digits and hyphens');
  if (a.auth === 'cli-login' && !a.configDir) problems.push('a cli-login account needs configDir');
  if (a.auth === 'cli-default' && a.provider === 'other') problems.push('only claude, codex and gemini have a sign-in of their own');
  if (a.auth === 'api-key' && !a.secretRef) problems.push('an api-key account needs secretRef (a name, never the key)');
  for (const [field, value] of Object.entries({ label: a.label, configDir: a.configDir, secretRef: a.secretRef, plan: a.plan })) {
    if (typeof value === 'string' && SECRETISH.test(value)) problems.push(`${field} looks like a secret; store a reference instead`);
  }
  if (a.auth === 'cli-login' && a.configDir && CONFIG_DIR_ENV[a.provider] === undefined) {
    problems.push(`${a.provider} has no known configuration-directory variable; use the default login or an api-key account`);
  }
  return problems;
}

/** The variables each provider reads an API key from; the first is the one onecrew sets for a key account. */
export const KEY_ENV: Record<Provider, readonly string[]> = {
  claude: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
  codex: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  opencode: [],
  other: [],
};

/**
 * The environment that runs the provider CLI as this account, built from the person's own.
 * Keys and sign-in folders of the other providers are removed. A separate sign-in folder drops any API key variable, which the CLI would otherwise use and bill instead of that
 * sign-in. A key account gets its key under the name the provider reads.
 */
export function envFor(a: Account, base: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined) env[k] = v;
  // Another provider's keys and sign-in folder are not this account's business: the child must not be able to use or leak them.
  if (a.provider !== 'other') {
    for (const q of ['claude', 'codex', 'gemini'] as const) {
      if (q === a.provider) continue;
      for (const k of KEY_ENV[q]) delete env[k];
      const other = CONFIG_DIR_ENV[q];
      if (other) delete env[other];
    }
  }
  const folder = CONFIG_DIR_ENV[a.provider];
  if (a.auth === 'cli-login') {
    for (const k of KEY_ENV[a.provider]) delete env[k];
    const dir = a.configDir;
    if (dir) {
      if (folder) env[folder] = dir;
      for (const [name, inside] of Object.entries(ALSO[a.provider] ?? {})) env[name] = join(dir, inside);
    }
  } else if (a.auth === 'api-key' && a.secretRef) {
    const key = base[a.secretRef];
    const name = KEY_ENV[a.provider][0];
    if (key && name) {
      for (const k of KEY_ENV[a.provider]) delete env[k];
      env[name] = key;
    }
  }
  return env;
}

/** Why a key account cannot run here, or null. */
export function missingKey(a: Account, env: Record<string, string | undefined>): string | null {
  return a.auth === 'api-key' && a.secretRef && !env[a.secretRef] ? `${a.id} reads its key from ${a.secretRef}, which is not set here` : null;
}
