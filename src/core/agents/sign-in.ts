/**
 * Whether a coding agent is already signed in with an account (a subscription), and which command signs it in.
 *
 * Claude Code answers for itself where it has the `auth` command (`claude auth status`, JSON with `loggedIn`), so an
 * expired or removed sign-in is not taken for a live one. That command is used only when `claude --help` lists it: an
 * older Claude Code would take `auth status` as a prompt and start a session. Every other case looks only at whether
 * the program's own sign-in file exists; nothing in it is read.
 */
import { execFile } from 'node:child_process';
import { accountSignInFound } from '../agentpane/signed-in.ts';
import { invocation, type AgentProviderId } from './providers.ts';

export type Capture = (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<{ code: number; stdout: string }>;

/** Key variables are left out, so the answer is about the account sign-in and not about a key. */
const KEY_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];

const capture: Capture = (file, args, env) => new Promise((resolve) => {
  // stdin is not the terminal: nothing here can wait for a key or read one meant for something else.
  const child = execFile(file, args, { env, timeout: 20_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
    resolve({ code: err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0, stdout: String(stdout) });
  });
  child.stdin?.end();
});

export interface SignInDeps {
  run?: Capture;
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
}

/** Whether this Claude Code lists the `auth` command in its help. */
export async function claudeHasAuth(path: string, d: SignInDeps = {}): Promise<boolean> {
  const inv = invocation(path, ['--help']);
  const r = await (d.run ?? capture)(inv.file, inv.args, d.env ?? process.env);
  const commands = r.stdout.split(/^Commands:\s*$/m)[1];
  return r.code === 0 && !!commands && /^\s{1,6}auth\b/m.test(commands);
}

/** Claude Code's own answer, or null when it gives none that can be read. */
export async function claudeStatus(path: string, d: SignInDeps = {}): Promise<boolean | null> {
  const env: NodeJS.ProcessEnv = { ...(d.env ?? process.env) };
  for (const k of KEY_VARS) delete env[k];
  const inv = invocation(path, ['auth', 'status', '--json']);
  const r = await (d.run ?? capture)(inv.file, inv.args, env);
  try {
    const answer = JSON.parse(r.stdout.trim()) as { loggedIn?: unknown };
    return typeof answer.loggedIn === 'boolean' ? answer.loggedIn : null;
  } catch { return null; }
}

/**
 * A finder that remembers per run whether Claude Code has the `auth` command, so the help is read once.
 * `path` is where the program is installed, or null when it is not.
 */
export function signInChecker(d: SignInDeps = {}): {
  signedIn: (id: AgentProviderId, path: string | null) => Promise<boolean>;
  command: (id: AgentProviderId, path: string | null) => Promise<{ args: string[]; hint: string }>;
} {
  const hasAuth = new Map<string, Promise<boolean>>();
  const authOf = (path: string) => { let p = hasAuth.get(path); if (!p) { p = claudeHasAuth(path, d).catch(() => false); hasAuth.set(path, p); } return p; };
  const files = (id: AgentProviderId) => accountSignInFound(id, { ...(d.home ? { home: d.home } : {}), env: d.env ?? process.env, ...(d.platform ? { platform: d.platform } : {}) });
  return {
    signedIn: async (id, path) => {
      if (id === 'claude' && path && await authOf(path)) {
        const said = await claudeStatus(path, d).catch(() => null);
        if (said !== null) return said;
      }
      return files(id);
    },
    command: async (id, path) => {
      if (id === 'codex') return { args: ['login'], hint: 'Sign in on the page it opens; it closes by itself when you are done.' };
      if (id === 'claude' && path && await authOf(path)) return { args: ['auth', 'login'], hint: 'Sign in on the page it opens; it closes by itself when you are done.' };
      if (id === 'claude') return { args: [], hint: 'Type /login and sign in, then type /exit to come back here.' };
      return { args: [], hint: 'Sign in when it asks, then exit it to come back here.' };
    },
  };
}
