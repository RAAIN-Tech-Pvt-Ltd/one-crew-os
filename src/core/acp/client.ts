/**
 * A minimal client for the Agent Client Protocol (version 1): JSON-RPC 2.0, one message per line over the agent's
 * stdin and stdout. The agent is a child process started with an argument list, never through a shell string.
 *
 * Whatever the agent sends is bounded: long lines and junk are dropped and counted, and too much of either ends it.
 * File and terminal capabilities are not offered, so the agent uses its own tools under its own permissions.
 */
import { spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import type { Readable, Writable } from 'node:stream';
import { VERSION } from '../daemon/supervisor.ts';
import { killTree } from '../proc.ts';

export const PROTOCOL_VERSION = 1;

export class AcpError extends Error {
  readonly code: 'start' | 'version' | 'auth' | 'timeout' | 'crash' | 'junk' | 'agent';
  constructor(code: AcpError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

export interface PermissionOption { optionId: string; name: string; kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' }
export interface PermissionRequest { title: string; options: PermissionOption[] }
export type PermissionAnswer = (r: PermissionRequest) => Promise<string | null>;

export interface AcpHandlers {
  /** One `session/update`, as the agent sent it. */
  update: (update: Record<string, unknown>) => void;
  /** The option id chosen, or null to refuse. */
  permission: PermissionAnswer;
  /** Lines from the agent's stderr. */
  log?: (line: string) => void;
}

export interface AcpLimits {
  /** Longest line accepted [4 MB]. */
  maxLine?: number;
  /** Junk lines tolerated before the agent is ended [50]. */
  maxJunk?: number;
  /** For `initialize` and `session/new` [60 s]. */
  startMs?: number;
  /** How long a cancel may take before the process tree is ended [10 s]. */
  cancelMs?: number;
}

interface Pending { resolve: (v: unknown) => void; reject: (e: Error) => void; method: string }

const rec = (v: unknown): Record<string, unknown> | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

export class AcpClient {
  private child: ChildProcessByStdio<Writable, Readable, Readable> | undefined;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private buffer = '';
  private skipping = false;
  private junkLines = 0;
  private decoder = new StringDecoder('utf8');
  private permissions = new Set<number | string>();
  private dead: AcpError | undefined;
  private cancelling = false;
  private sessionId = '';
  private handlers: AcpHandlers;
  private limits: Required<AcpLimits>;

  constructor(handlers: AcpHandlers, limits: AcpLimits = {}) {
    this.handlers = handlers;
    this.limits = { maxLine: limits.maxLine ?? 4 * 1024 * 1024, maxJunk: limits.maxJunk ?? 50, startMs: limits.startMs ?? 60_000, cancelMs: limits.cancelMs ?? 10_000 };
  }

  get pid(): number | undefined { return this.child?.pid; }
  get droppedLines(): number { return this.junkLines; }

  /** Starts the agent and does the handshake. Throws an AcpError that says what to do instead. */
  async open(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<{ agent: string }> {
    const child = spawn(file, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    this.child = child;
    child.stdin.on('error', () => { /* a dead agent is reported by its exit */ });
    child.stdout.on('data', (d: Buffer) => this.feed(d));
    let err = '';
    child.stderr.on('data', (d: Buffer) => {
      err = (err + d.toString('utf8')).slice(-20_000);
      const lines = err.split('\n');
      err = lines.pop() ?? '';
      for (const l of lines) this.handlers.log?.(l.slice(0, 500));
    });
    child.on('error', (e) => this.fail(new AcpError('start', `could not start the agent: ${e.message}`)));
    child.on('close', (code) => this.fail(new AcpError('crash', `the agent stopped (exit ${code ?? 'none'})`)));

    const init = rec(await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: 'onecrew', version: VERSION },
    }, this.limits.startMs));
    if (init?.protocolVersion !== PROTOCOL_VERSION) {
      await this.close();
      throw new AcpError('version', `the agent speaks protocol version ${String(init?.protocolVersion)}, this client speaks ${PROTOCOL_VERSION}: open its own screen instead with onecrew agent start`);
    }
    const info = rec(init.agentInfo);
    return { agent: [info?.name, info?.version].filter(Boolean).join(' ') || 'agent' };
  }

  async newSession(cwd: string): Promise<string> {
    let r: Record<string, unknown> | undefined;
    try {
      r = rec(await this.request('session/new', { cwd, mcpServers: [] }, this.limits.startMs));
    } catch (e) {
      if (e instanceof AcpError && e.code === 'agent' && /auth|api key|sign.?in|log.?in|credential/i.test(e.message)) {
        throw new AcpError('auth', `the agent wants you to sign in first: onecrew agent login <agent> (${e.message})`);
      }
      throw e;
    }
    if (typeof r?.sessionId !== 'string') throw new AcpError('agent', 'the agent opened no session');
    this.sessionId = r.sessionId;
    return r.sessionId;
  }

  /** Sends the prompt and waits for the turn to end. Resolves with the stop reason. */
  async prompt(text: string, timeoutMs: number): Promise<string> {
    const timer = setTimeout(() => { void this.cancel(); }, timeoutMs);
    try {
      const r = rec(await this.request('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text }] }));
      return typeof r?.stopReason === 'string' ? r.stopReason : 'unknown';
    } finally {
      clearTimeout(timer);
    }
  }

  /** Asks the agent to stop the turn; pending permission requests are answered as cancelled. */
  async cancel(): Promise<void> {
    if (this.cancelling || this.dead || !this.sessionId) return;
    this.cancelling = true;
    for (const id of this.permissions) this.send({ jsonrpc: '2.0', id, result: { outcome: { outcome: 'cancelled' } } });
    this.permissions.clear();
    this.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } });
    setTimeout(() => { if (!this.dead) void this.close(new AcpError('timeout', 'the agent did not stop when asked')); }, this.limits.cancelMs).unref();
  }

  /** Ends the agent and everything it started. */
  async close(reason?: AcpError): Promise<void> {
    const child = this.child;
    if (reason) this.fail(reason);
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      child.stdin.end();
      await killTree(child.pid, 1000);
    }
  }

  private fail(error: AcpError): void {
    if (this.dead) return;
    this.dead = error;
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
  }

  private send(message: unknown): void {
    if (this.dead || !this.child?.stdin.writable) return;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private request(method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    if (this.dead) return Promise.reject(this.dead);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs ? setTimeout(() => { this.pending.delete(id); const e = new AcpError('timeout', `no answer to ${method} within ${Math.round(timeoutMs / 1000)}s`); reject(e); void this.close(e); }, timeoutMs) : undefined;
      this.pending.set(id, {
        method,
        resolve: (v) => { if (timer) clearTimeout(timer); resolve(v); },
        reject: (e) => { if (timer) clearTimeout(timer); reject(e); },
      });
      this.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  private junk(): void {
    this.junkLines += 1;
    if (this.junkLines > this.limits.maxJunk) void this.close(new AcpError('junk', `the agent wrote ${this.junkLines} lines that are not protocol messages`));
  }

  private feed(data: Buffer): void {
    this.buffer += this.decoder.write(data);
    for (;;) {
      const nl = this.buffer.indexOf('\n');
      if (nl < 0) break;
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (this.skipping) { this.skipping = false; continue; }
      if (line) this.receive(line);
    }
    if (this.buffer.length > this.limits.maxLine) {
      this.buffer = '';
      this.skipping = true;
      this.junk();
    }
  }

  private receive(line: string): void {
    if (line.length > this.limits.maxLine) { this.junk(); return; }
    let m: Record<string, unknown> | undefined;
    try { m = rec(JSON.parse(line)); } catch { this.junk(); return; }
    if (!m) { this.junk(); return; }

    if (typeof m.method !== 'string') {
      const p = this.pending.get(m.id as number);
      if (!p) return;
      this.pending.delete(m.id as number);
      const err = rec(m.error);
      if (err) p.reject(new AcpError('agent', `${p.method}: ${String(err.message ?? 'error')}`));
      else p.resolve(m.result);
      return;
    }

    const params = rec(m.params);
    if (m.id === undefined) {
      const update = m.method === 'session/update' ? rec(params?.update) : undefined;
      if (update) this.handlers.update(update);
      return;
    }
    if (m.method === 'session/request_permission') { void this.askPermission(m.id as number | string, params); return; }
    // Everything else the agent may ask of a client (files, terminals) was not offered.
    this.send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'not offered by this client' } });
  }

  private async askPermission(id: number | string, params: Record<string, unknown> | undefined): Promise<void> {
    const options = (Array.isArray(params?.options) ? params.options : []).map(rec).filter((o): o is Record<string, unknown> => !!o && typeof o.optionId === 'string')
      .map((o) => ({ optionId: String(o.optionId), name: String(o.name ?? o.optionId), kind: String(o.kind ?? '') as PermissionOption['kind'] }));
    this.permissions.add(id);
    let chosen: string | null = null;
    try {
      chosen = await this.handlers.permission({ title: String(rec(params?.toolCall)?.title ?? rec(params?.toolCall)?.toolCallId ?? 'an action'), options });
    } catch {
      chosen = null;
    }
    if (!this.permissions.delete(id)) return; // answered as cancelled meanwhile
    const pick = options.find((o) => o.optionId === chosen) ?? (chosen === null ? options.find((o) => o.kind === 'reject_once') : undefined);
    this.send({ jsonrpc: '2.0', id, result: { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } } });
  }
}
