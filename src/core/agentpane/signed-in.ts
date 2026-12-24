/**
 * Whether a coding agent is signed in on this computer: its own sign-in file is there, or its key variable is set.
 * Only that a file exists is looked at; nothing in it is read. An installed program that nobody signed in to is not set
 * up, and gets no tab.
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PaneProvider } from './adapters.ts';

const FILES: Record<PaneProvider, string[][]> = {
  claude: [['.claude', '.credentials.json']],
  codex: [['.codex', 'auth.json']],
  gemini: [['.gemini', 'oauth_creds.json'], ['.gemini', 'google_accounts.json']],
  // OpenCode runs without a sign-in too, so having been used here is enough.
  opencode: [['.local', 'share', 'opencode']],
};
const KEYS: Record<PaneProvider, string[]> = { claude: ['ANTHROPIC_API_KEY'], codex: ['OPENAI_API_KEY'], gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], opencode: [] };

interface Where { home?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform }

/**
 * The files that would show an account sign-in, honouring each program's own folder variable: `CLAUDE_CONFIG_DIR`
 * holds Claude Code's files directly, `CODEX_HOME` holds Codex's, `GEMINI_CLI_HOME` stands in for the home folder, and
 * `XDG_DATA_HOME` for OpenCode's data folder.
 */
function signInFiles(provider: PaneProvider, o: Where): string[] {
  const home = o.home ?? homedir();
  const env = o.env ?? process.env;
  const mac = (o.platform ?? process.platform) === 'darwin';
  if (provider === 'claude') {
    const dir = env.CLAUDE_CONFIG_DIR;
    // On macOS Claude Code keeps its sign-in in the keychain; its settings file is what shows it was set up.
    if (dir) return [join(dir, '.credentials.json'), ...(mac ? [join(dir, '.claude.json')] : [])];
    return [...FILES.claude.map((f) => join(home, ...f)), ...(mac ? [join(home, '.claude.json')] : [])];
  }
  if (provider === 'codex' && env.CODEX_HOME) return [join(env.CODEX_HOME, 'auth.json')];
  if (provider === 'gemini' && env.GEMINI_CLI_HOME) return FILES.gemini.map((f) => join(env.GEMINI_CLI_HOME!, ...f));
  if (provider === 'opencode' && env.XDG_DATA_HOME) return [join(env.XDG_DATA_HOME, 'opencode')];
  return FILES[provider].map((f) => join(home, ...f));
}

/** Signed in with an account (a subscription), not with a key: the program's own sign-in file is there. */
export function accountSignInFound(provider: PaneProvider, o: Where = {}): boolean {
  return signInFiles(provider, o).some((f) => existsSync(f));
}

export function signedIn(provider: PaneProvider, o: Where = {}): boolean {
  if (KEYS[provider].some((k) => (o.env ?? process.env)[k])) return true;
  return accountSignInFound(provider, o);
}
