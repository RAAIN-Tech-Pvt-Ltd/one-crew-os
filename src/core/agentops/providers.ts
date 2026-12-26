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
import { StringDecoder } from 'node:string_decoder';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { killTree } from '../proc.ts';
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

/** Writes to a program that is asked more than once; with nothing to say, it is told that was all. */
export type Say = (text?: string) => void;
export type Spawner = (cmd: string, args: string[], opts: { cwd: string; env: Record<string, string>; input: string; timeoutMs: number; /** Each piece of output as it comes. */ onOut?: (text: string, say: Say) => void; /** Its input stays open after `input`, until `say()`. */ talks?: boolean; /** Ends the program and what it started. */ signal?: AbortSignal }) => Promise<{ code: number; stdout: string; stderr: string }>;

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

/** Someone is watching the answer: `onText` gets all of it so far, and nothing when an attempt begins. */
export interface Live { onText: (text: string) => void; signal?: AbortSignal }

/** What Claude Code writes as it goes, and the result line its one-piece form would have been. */
function claudeLive(live: Live): { onOut: (chunk: string) => void; result: (stdout: string) => string } {
  let rest = '', text = '';
  const line = (l: string): void => {
    let e: Record<string, unknown> | undefined;
    try { e = rec(JSON.parse(l)); } catch { return; }
    const d = rec(rec(e?.event)?.delta);
    if (e?.type === 'stream_event' && d?.type === 'text_delta' && typeof d.text === 'string') { text += d.text; live.onText(text); }
  };
  return {
    onOut: (chunk) => { const lines = (rest + chunk).split('\n'); rest = lines.pop()!; for (const l of lines) line(l); },
    result: (stdout) => stdout.split('\n').findLast((l) => /"type"\s*:\s*"result"/.test(l)) ?? stdout,
  };
}

/**
 * Codex writes an answer word by word only as its app server; `codex exec` prints it when it is finished. The same
 * settings are given either way. Undefined when it was asked for something only `exec` knows, or has no app server.
 */
async function codexLive(req: RunRequest, env: Record<string, string>, spawner: Spawner, timeoutMs: number, live: Live): Promise<RunResult | undefined> {
  const args: string[] = [];
  let sandbox = 'read-only';
  for (let i = 0, x = req.extraArgs ?? []; i < x.length; i++) {
    if (x[i] === '-c') args.push('-c', x[++i]!); else if (x[i] === '--sandbox') sandbox = x[++i]!; else if (x[i] !== '--skip-git-repo-check') return undefined;
  }
  let rest = '', now = '', answer = '', problem = '', session = '', usage: RunResult['usage'], begun = false, done = false;
  const line = (m: object): string => `${JSON.stringify(m)}\n`;
  const heard = (m: Record<string, unknown>, say: Say): void => {
    const p = rec(m.params), result = rec(m.result), failed = rec(m.error);
    if (m.id !== undefined && typeof m.method === 'string') return say(line({ id: m.id, error: { code: -32601, message: 'nothing may be asked here' } }));
    if (failed && m.id !== undefined) { problem = String(failed.message ?? 'Codex refused the question'); return say(); }
    if (m.id === 1) say(line({ method: 'initialized' }) + line({ id: 2, method: 'thread/start', params: { cwd: req.cwd, sandbox, approvalPolicy: 'never', ephemeral: true, ...(req.model ? { model: req.model } : {}) } }));
    else if (m.id === 2) { session = String(rec(result?.thread)?.id ?? ''); begun = true; say(line({ id: 3, method: 'turn/start', params: { threadId: session, input: [{ type: 'text', text: req.prompt, text_elements: [] }], ...(req.effort ? { effort: req.effort } : {}) } })); }
    else if (m.method === 'item/agentMessage/delta') { now += String(p?.delta ?? ''); live.onText(now); }
    else if (m.method === 'item/started' && rec(p?.item)?.type === 'agentMessage') now = '';
    else if (m.method === 'item/completed' && rec(p?.item)?.type === 'agentMessage') answer = String(rec(p?.item)?.text ?? now);
    else if (m.method === 'thread/tokenUsage/updated') { const t = rec(rec(p?.tokenUsage)?.total), n = (k: string): number => Number(t?.[k] ?? 0); usage = { inputTokens: n('inputTokens') - n('cachedInputTokens'), outputTokens: n('outputTokens'), cacheReadTokens: n('cachedInputTokens'), cacheWriteTokens: 0 }; }
    else if (m.method === 'error' && p?.willRetry !== true) problem = String(rec(p?.error)?.message ?? 'Codex failed');
    else if (m.method === 'turn/completed') { const t = rec(p?.turn); done = t?.status === 'completed'; if (!done) problem ||= String(rec(t?.error)?.message ?? `Codex ended: ${String(t?.status)}`); say(); }
  };
  const res = await spawner('codex', ['app-server', ...args], { cwd: req.cwd, env, timeoutMs, talks: true, input: line({ id: 1, method: 'initialize', params: { clientInfo: { name: 'onecrew', title: 'OneCrew OS', version: '1' }, capabilities: null } }), ...(live.signal ? { signal: live.signal } : {}),
    onOut: (chunk, say) => { const lines = (rest + chunk).split('\n'); rest = lines.pop()!; for (const l of lines) { let m: Record<string, unknown> | undefined; try { m = rec(JSON.parse(l)); } catch { continue; } if (m) heard(m, say); } } });
  if (!begun && !live.signal?.aborted) return undefined;
  if (!done && !live.signal?.aborted) problem ||= 'Codex stopped before the answer was finished';
  return { exitCode: done ? 0 : res.code || 1, stdout: answer, stderr: done ? res.stderr : `${problem}\n${res.stderr}`.trim(), text: answer.trim(), isError: !done, ...(session ? { sessionId: session } : {}), ...(usage ? { usage } : {}) };
}

export async function runProvider(req: RunRequest, spawner: Spawner = nodeSpawner, timeoutMs = 60 * 60 * 1000, live?: Live): Promise<RunResult> {
  const built = buildArgs(req);
  if (!built) return { exitCode: 2, stdout: '', stderr: `no runner for provider ${req.account.provider}`, text: '', isError: true };
  const missing = missingKey(req.account, process.env);
  if (missing) return { exitCode: 2, stdout: '', stderr: missing, text: '', isError: true };
  const env = envFor(req.account, scrubbedEnv());
  const claude = live && req.account.provider === 'claude' ? claudeLive(live) : undefined;
  if (claude) built.args.splice(built.args.indexOf('json'), 1, 'stream-json', '--verbose', '--include-partial-messages');
  live?.onText('');
  if (live && req.account.provider === 'codex' && !req.resume) { const r = await codexLive(req, env, spawner, timeoutMs, live); if (r) return r; }
  const res = await spawner(built.cmd, built.args, { cwd: req.cwd, env, input: req.prompt, timeoutMs, ...(claude ? { onOut: claude.onOut } : {}), ...(live?.signal ? { signal: live.signal } : {}) });
  const parsed = req.account.provider === 'claude' ? parseClaudeResult(claude ? claude.result(res.stdout) : res.stdout) : req.account.provider === 'opencode' ? parseOpencodeResult(res.stdout) : { text: res.stdout.trim(), isError: false };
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
    // A letter outside English is several bytes, which two pieces of output may share.
    const said = new StringDecoder('utf8'), wrong = new StringDecoder('utf8');
    child.stdout.on('data', (d: Buffer) => { const t = said.write(d); opts.onOut?.(t, say); if (stdout.length < cap) stdout += t; });
    child.stderr.on('data', (d: Buffer) => { if (stderr.length < cap) stderr += wrong.write(d); });
    const say: Say = (t) => { if (child.stdin.writable) { if (t === undefined) child.stdin.end(); else child.stdin.write(t); } };
    const stop = (): void => { if (child.pid) void killTree(child.pid, 1_000); };
    if (opts.signal?.aborted) stop(); else opts.signal?.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: 127, stdout, stderr: `${stderr}${e.message}` }); });
    child.on('close', (code) => { clearTimeout(timer); opts.signal?.removeEventListener('abort', stop); resolve({ code: code ?? 1, stdout, stderr }); });
    child.stdin.on('error', () => undefined);
    if (opts.talks) child.stdin.write(opts.input); else child.stdin.end(opts.input);
  });
