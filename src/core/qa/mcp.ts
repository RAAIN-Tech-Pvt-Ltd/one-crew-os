/**
 * The two ends of the Model Context Protocol a run needs: a client for the tool that drives the screen, started as a
 * child process, and a server that offers the agent this run's own tools on this computer. Both speak only what is used.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';

export interface Tool { name: string; description: string; inputSchema: Record<string, unknown>; annotations?: { readOnlyHint?: boolean } }
export type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export interface ToolResult { content: Content[]; isError?: boolean }
export const said = (text: string, isError = false): ToolResult => ({ content: [{ type: 'text', text }], ...(isError ? { isError } : {}) });
export const textOf = (r: ToolResult): string => r.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');

const PROTOCOL = '2025-06-18';
interface Reply { id?: number; result?: unknown; error?: { message: string } }

export class McpClient {
  private child: ChildProcess;
  private next = 1;
  private waiting = new Map<number, { take: (r: Reply) => void; timer: NodeJS.Timeout }>();
  private errors = '';
  private ended: string | undefined;
  private constructor(child: ChildProcess) {
    this.child = child;
    createInterface({ input: child.stdout! }).on('line', (l) => {
      let m: Reply;
      try { m = JSON.parse(l) as Reply; } catch { return; }
      const w = m.id === undefined ? undefined : this.waiting.get(m.id);
      if (w) { this.waiting.delete(m.id!); clearTimeout(w.timer); w.take(m); }
    });
    child.stderr!.on('data', (d: Buffer) => { this.errors = (this.errors + d.toString()).slice(-2000); });
    const gone = (why: string): void => { this.ended ??= why; for (const w of this.waiting.values()) { clearTimeout(w.timer); w.take({ error: { message: this.ended! } }); } this.waiting.clear(); };
    child.on('error', (e) => gone(e.message));
    child.on('close', () => gone(`the tool ended${this.errors.trim() ? `: ${this.errors.trim().split('\n').at(-1)}` : ''}`));
    child.stdin!.on('error', () => undefined);
  }
  static async start(cmd: string, args: string[], o: { cwd: string; env: NodeJS.ProcessEnv }): Promise<McpClient> {
    const c = new McpClient(spawn(cmd, args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }));
    try { await c.ask('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'onecrew', version: '1' } }, 60_000); } catch (e) { c.close(); throw e; }
    c.child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    return c;
  }
  private async ask(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (this.ended) throw new Error(this.ended);
    const id = this.next++;
    const r = await new Promise<Reply>((take) => {
      const timer = setTimeout(() => { this.waiting.delete(id); take({ error: { message: `${method} took longer than ${timeoutMs / 1000} seconds` } }); }, timeoutMs);
      this.waiting.set(id, { take, timer });
      this.child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    if (r.error) throw new Error(r.error.message);
    return r.result;
  }
  async tools(): Promise<Tool[]> { return ((await this.ask('tools/list', {}, 30_000)) as { tools: Tool[] }).tools; }
  async call(name: string, args: Record<string, unknown> = {}, timeoutMs = 90_000): Promise<ToolResult> { return (await this.ask('tools/call', { name, arguments: args }, timeoutMs)) as ToolResult; }
  close(): void { this.child.kill(); }
}

export interface McpServer { /** Its address holds the key, so nothing else on this computer finds it. */ url: string; close: () => Promise<void> }

/** Offers `tools` to one agent. Calls are carried out one after another, as a person would. */
export async function serveMcp(tools: readonly Tool[], call: (name: string, args: Record<string, unknown>) => Promise<ToolResult>): Promise<McpServer> {
  const key = randomBytes(24).toString('base64url');
  let last: Promise<unknown> = Promise.resolve();
  const answer = async (m: { id?: number | string; method?: string; params?: Record<string, unknown> }): Promise<object | undefined> => {
    if (m.id === undefined) return undefined;
    const ok = (result: unknown): object => ({ jsonrpc: '2.0', id: m.id, result });
    switch (m.method) {
      case 'initialize': return ok({ protocolVersion: String(m.params?.protocolVersion ?? PROTOCOL), capabilities: { tools: {} }, serverInfo: { name: 'onecrew-qa', version: '1' } });
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools });
      case 'tools/call': {
        const name = String(m.params?.name ?? '');
        if (!tools.some((t) => t.name === name)) return ok(said(`there is no tool ${name}`, true));
        const mine = last.then(() => call(name, (m.params?.arguments ?? {}) as Record<string, unknown>)).catch((e: Error) => said(e.message, true));
        last = mine;
        return ok(await mine);
      }
      default: return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `${m.method} is not offered here` } };
    }
  };
  const server = createServer((req, res) => {
    const end = (status: number, body?: object): void => { res.writeHead(status, body ? { 'content-type': 'application/json' } : {}); res.end(body ? JSON.stringify(body) : undefined); };
    // A page in a browser always names its origin; an agent never does.
    if (req.url !== `/${key}/mcp` || req.headers.origin !== undefined) return end(404);
    if (req.method !== 'POST') return end(405);
    let raw = '';
    req.on('data', (d: Buffer) => { raw += d.toString('utf8'); if (raw.length > 5_000_000) req.destroy(); });
    req.on('end', () => {
      let m: Parameters<typeof answer>[0];
      try { m = JSON.parse(raw) as typeof m; } catch { return end(400); }
      void answer(m).then((r) => (r ? end(200, r) : end(202)));
    });
  });
  // A tool may wait for a screen for longer than a web page should.
  server.requestTimeout = 0;
  await new Promise<void>((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/${key}/mcp`, close: () => new Promise((ok) => { server.closeAllConnections(); server.close(() => ok()); }) };
}
