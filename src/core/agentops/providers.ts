/**
 * How onecrew starts each provider's own command-line agent. onecrew runs the unmodified provider CLI as a child process in
 * the account's configuration directory and reads what it prints. The prompt goes in on standard input so no quoting or
 * length limit applies on any operating system.
 *
 * The Claude Code flags were checked against its documentation (`-p`, `--output-format json`, `--resume`, `--model`).
 * The Codex and Gemini forms were checked against the help each CLI prints (codex-cli 0.179.0 and gemini 0.74.1, on
 * 2026-12-18); that help is kept in test/fixtures/provider-help and test/provider-flags.test.ts holds every argument
 * onecrew passes to it. `onecrew` drift checks read the installed CLI's help for the same options.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Account, Provider } from '../capacity/accounts.ts';
import { envFor, missingKey } from '../capacity/accounts.ts';

export interface RunRequest {
  account: Account;
  prompt: string;
  cwd: string;
  /** Model alias, or undefined for the provider default. */
  model?: string;
  /** Reasoning effort; passed to providers whose command documents an option for it. */
  effort?: string;
  /** Resume this provider session instead of starting one. */
  resume?: string;
  /** Extra arguments the person supplied for the provider CLI (permission mode and similar). */
  extraArgs?: string[];
}

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  /** The text answer, when the provider printed structured output. */
  text: string;
  sessionId?: string;
  isError: boolean;
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd?: number };
  model?: string;
}

export type Spawner = (cmd: string, args: string[], opts: { cwd: string; env: Record<string, string>; input: string; timeoutMs: number }) => Promise<{ code: number; stdout: string; stderr: string }>;

export const PROVIDER_BIN: Record<Provider, string> = { claude: 'claude', codex: 'codex', gemini: 'gemini', opencode: 'opencode', other: '' };
/** True where the argument form was checked against the provider's own documentation or help. */
export const ARGS_VERIFIED: Record<Provider, boolean> = { claude: true, codex: true, gemini: true, opencode: false, other: false };

/**
 * `codex exec resume` does not take `--sandbox` (it exits with "unexpected argument"); the resumed session keeps its
 * own policy unless config overrides it. A sandbox choice in the extra arguments is passed as `-c sandbox_mode="..."`
 * instead, which Codex reads on resume and checks against its known modes.
 */
export function codexResumeArgs(extra: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < extra.length; i++) {
    const a = extra[i]!;
    const eq = /^(?:--sandbox|-s)=(.*)$/.exec(a);
    if (eq) out.push('-c', `sandbox_mode="${eq[1]!}"`);
    else if ((a === '--sandbox' || a === '-s') && i + 1 < extra.length) out.push('-c', `sandbox_mode="${extra[++i]!}"`);
    else out.push(a);
  }
  return out;
}

export function buildArgs(req: RunRequest): { cmd: string; args: string[] } | undefined {
  const { provider } = req.account;
  const extra = req.extraArgs ?? [];
  switch (provider) {
    case 'claude':
      return { cmd: 'claude', args: ['-p', '--output-format', 'json', ...(req.model ? ['--model', req.model] : []), ...(req.effort ? ['--effort', req.effort] : []), ...(req.resume ? ['--resume', req.resume] : []), ...extra] };
    case 'codex':
      // Codex reads its reasoning effort from config; `-c key=value` overrides one key, as the pane already uses.
      return { cmd: 'codex', args: req.resume ? ['exec', 'resume', req.resume, ...(req.model ? ['-m', req.model] : []), ...(req.effort ? ['-c', `model_reasoning_effort=${req.effort}`] : []), ...codexResumeArgs(extra), '-'] : ['exec', ...(req.model ? ['-m', req.model] : []), ...(req.effort ? ['-c', `model_reasoning_effort=${req.effort}`] : []), ...extra, '-'] };
    case 'gemini':
      // Gemini CLI resumes a session by id; `-p` carries the prompt, as its read-only checks already assume. The
      // provider itself says when an id cannot be found, so nothing here pretends a transcript was verified.
      return { cmd: 'gemini', args: ['-p', '', ...(req.model ? ['-m', req.model] : []), ...(req.resume ? ['--resume', req.resume] : []), ...extra] };
    case 'opencode':
      return { cmd: 'opencode', args: ['run', '--format', 'json', ...(req.model ? ['--model', req.model] : []), ...(req.resume ? ['--session', req.resume] : []), ...extra] };
    default:
      return undefined;
  }
}

const rec = (v: unknown): Record<string, unknown> | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** Reads Claude Code's `--output-format json` result; anything else is returned as plain text. */
export function parseClaudeResult(stdout: string): Pick<RunResult, 'text' | 'sessionId' | 'isError' | 'usage' | 'model'> {
  let v: unknown;
  try {
    v = JSON.parse(stdout.trim());
  } catch {
    return { text: stdout.trim(), isError: false };
  }
  const o = rec(Array.isArray(v) ? v[v.length - 1] : v);
  if (!o) return { text: stdout.trim(), isError: false };
  const u = rec(o.usage);
  const cost = typeof o.total_cost_usd === 'number' ? o.total_cost_usd : undefined;
  const modelUsage = rec(o.modelUsage);
  return {
    text: typeof o.result === 'string' ? o.result : '',
    sessionId: typeof o.session_id === 'string' ? o.session_id : undefined,
    isError: o.is_error === true,
    model: modelUsage ? Object.keys(modelUsage)[0] : undefined,
    usage: u || cost !== undefined
      ? { inputTokens: num(u?.input_tokens), outputTokens: num(u?.output_tokens), cacheReadTokens: num(u?.cache_read_input_tokens), cacheWriteTokens: num(u?.cache_creation_input_tokens), costUsd: cost }
      : undefined,
  };
}

/** Reads `opencode run --format json`, one event a line; output in any other form is returned as plain text. */
export function parseOpencodeResult(stdout: string): Pick<RunResult, 'text' | 'sessionId' | 'isError' | 'usage'> {
  const text: string[] = [];
  const used = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  let cost: number | undefined;
  let sessionId: string | undefined;
  let isError = false;
  let events = 0;
  for (const line of stdout.split(/\r?\n/)) {
    let e: Record<string, unknown> | undefined;
    try { e = rec(JSON.parse(line)); } catch { continue; }
    if (!e) continue;
    events++;
    if (typeof e.sessionID === 'string') sessionId = e.sessionID;
    const part = rec(e.part) ?? {};
    if (e.type === 'text' && typeof part.text === 'string') text.push(part.text);
    if (e.type === 'error') isError = true;
    if (e.type === 'step_finish') {
      const t = rec(part.tokens) ?? {};
      const cache = rec(t.cache) ?? {};
      used.inputTokens += num(t.input);
      used.outputTokens += num(t.output);
      used.cacheReadTokens += num(cache.read);
      used.cacheWriteTokens += num(cache.write);
      if (typeof part.cost === 'number') cost = (cost ?? 0) + part.cost;
    }
  }
  if (!events) return { text: stdout.trim(), isError: false };
  const any = used.inputTokens + used.outputTokens + used.cacheReadTokens + used.cacheWriteTokens > 0;
  return { text: text.join('\n'), sessionId, isError, ...(any ? { usage: { ...used, costUsd: cost } } : {}) };
}

export async function runProvider(req: RunRequest, spawner: Spawner = nodeSpawner, timeoutMs = 60 * 60 * 1000): Promise<RunResult> {
  const built = buildArgs(req);
  if (!built) return { exitCode: 2, stdout: '', stderr: `no runner for provider ${req.account.provider}`, text: '', isError: true };
  const missing = missingKey(req.account, process.env);
  if (missing) return { exitCode: 2, stdout: '', stderr: missing, text: '', isError: true };
  const env = envFor(req.account, scrubbedEnv());
  const res = await spawner(built.cmd, built.args, { cwd: req.cwd, env, input: req.prompt, timeoutMs });
  const parsed = req.account.provider === 'claude' ? parseClaudeResult(res.stdout) : req.account.provider === 'opencode' ? parseOpencodeResult(res.stdout) : { text: res.stdout.trim(), isError: false };
  return { exitCode: res.code, stdout: res.stdout, stderr: res.stderr, ...parsed, isError: res.code !== 0 || parsed.isError };
}

/** The environment a provider CLI inherits: the person's own, minus other products' credentials onecrew never needs. */
export function scrubbedEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (/^(ONECREW_LICENSE|ONECREW_TOKEN|ONECREW_SECRETS_KEY)/.test(k)) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Resolves a bare command on Windows the way the shell would, so spawn starts the real program itself. Node finds only
 * `.exe` on PATH; the provider CLIs are often npm `.cmd` shims, which need cmd.exe to start.
 */
export function windowsSearchPath(cmd: string, env: NodeJS.ProcessEnv | Record<string, string> = process.env): string | undefined {
  const hasExt = /\.[A-Za-z0-9]+$/.test(cmd);
  const dirs = (env.PATH ?? env.Path ?? '').split(';').map((d) => d.replace(/^"|"$/g, '').trim()).filter(Boolean);
  const exts = hasExt ? [''] : (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  if (/[\\/]/.test(cmd)) return existsSync(cmd) ? cmd : undefined;
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, `${cmd}${ext}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

/**
 * Wraps one argument for cmd.exe's parser. Anything outside the characters cmd.exe treats literally is quoted, so a
 * `&`, `|`, `<`, `>` or `^` in a model alias or an extra argument stays data. `%NAME%` is still expanded inside quotes:
 * that is the one thing this cannot escape, and the reason a provider is started directly when it is not a `.cmd` shim.
 */
function cmdArgument(s: string): string {
  return /^[A-Za-z0-9_@+=:,./\\-]+$/.test(s) ? s : `"${s.replace(/(\\*)"/g, '$1$1\\"')}"`;
}

export const nodeSpawner: Spawner = (cmd, args, opts) =>
  new Promise((resolve) => {
    // On Windows no argument travels through a shell: a native program is started directly, and an npm `.cmd`/`.bat`
    // shim (cmd.exe is the only way to start one) receives the arguments as separate quoted ones, so a model alias or
    // extra argument with a space stays one argument. cmd.exe still expands `%NAME%`; nothing else is re-parsed.
    // A command that is not found surfaces as an error, reported below.
    const resolved = process.platform === 'win32' ? windowsSearchPath(cmd, opts.env) : undefined;
    const file = resolved ?? cmd;
    const shim = process.platform === 'win32' && /\.(cmd|bat)$/i.test(file);
    const child = shim
      ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${[file, ...args].map(cmdArgument).join(' ')}"`], { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: true })
      : spawn(file, args, { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    const cap = 8 * 1024 * 1024;
    child.stdout.on('data', (d: Buffer) => { if (stdout.length < cap) stdout += d.toString('utf8'); });
    child.stderr.on('data', (d: Buffer) => { if (stderr.length < cap) stderr += d.toString('utf8'); });
    const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: 127, stdout, stderr: `${stderr}${e.message}` }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }); });
    child.stdin.on('error', () => undefined);
    child.stdin.end(opts.input);
  });
