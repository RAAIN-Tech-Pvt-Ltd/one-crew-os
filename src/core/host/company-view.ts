/**
 * The company server's own pages and actions, used from this computer as the person signed in to it. The server decides
 * what they may read and do, exactly as in a browser there; nothing it answers is kept here.
 */
import { randomBytes } from 'node:crypto';
import { hubAddress, remoteSession } from '../hub/client.ts';

export interface Answer { status: number; text: string }
export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; redirect: 'error'; signal: AbortSignal }) => Promise<{ status: number; text: () => Promise<string> }>;

/** Some pages wait for GitHub on the server, so this is longer than an ordinary call. */
const WAIT_MS = 60_000;

export class CompanyView {
  private readonly home: string;
  private readonly http: Fetch;
  constructor(home: string, http: Fetch = fetch) { this.home = home; this.http = http; }

  /** The server this computer is signed in to. */
  address(): string | undefined {
    const a = hubAddress(this.home);
    return a && remoteSession(this.home, a) ? a : undefined;
  }

  /** One call to the server. `path` is `read/<name>?…`, `do/<name>` or `sign-in/<step>?for=…`. */
  async ask(method: 'GET' | 'POST', path: string, body?: unknown, key?: string): Promise<Answer> {
    const address = this.address(), session = address && remoteSession(this.home, address);
    if (!address || !session) return { status: 401, text: 'This computer is not signed in to a company server: onecrew host connect https://<address>' };
    const host = new URL(address).host;
    let r: Awaited<ReturnType<Fetch>>, text: string;
    try {
      r = await this.http(`${address}/api/app/${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(WAIT_MS),
        headers: { accept: 'application/json', authorization: `Bearer ${session}`, ...(method === 'POST' ? { 'content-type': 'application/json', 'idempotency-key': key ?? randomBytes(12).toString('hex') } : {}) },
        ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
      });
      text = await r.text();
    } catch (e) { return { status: 502, text: `${host} did not answer: ${(e as Error).name === 'TimeoutError' ? 'it took more than a minute' : ((e as Error).cause as Error | undefined)?.message ?? (e as Error).message}` }; }
    if (r.status === 401) return { status: 401, text: `Your sign-in on ${host} ended. It lasts 8 hours: onecrew host connect ${address}` };
    // A server from before this was there answers its own not-found, which is not JSON of ours.
    if (r.status === 404 && path === 'read/session') return { status: 502, text: `${host} runs an older version, which cannot be used from a computer. Update it, or open it in the browser.` };
    return { status: r.status, text };
  }

  /** The same call for a command: the answer read, or why not. */
  async take<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const a = await this.ask(method, path, body);
    let v: unknown;
    try { v = JSON.parse(a.text); } catch { /* words, not data */ }
    if (a.status === 200 && v !== undefined) return v as T;
    throw new Error((v as { error?: string } | undefined)?.error ?? (a.text || `the server answered ${a.status}`));
  }
}

export interface CompanySession { reads: string[]; actions: { name: string; confirm: boolean }[]; host: { company: string; you: string } }

const plain = (v: unknown): string | undefined => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : typeof v === 'number' || typeof v === 'boolean' ? String(v) : undefined);
const FIRST = ['id', 'n', 'name', 'repo', 'title', 'topic', 'state', 'status'];
const MOST = 6, LONG = 80;

/** What a page holds, in lines: each list with its rows, then what stands alone. */
export function describe(data: unknown): string[] {
  if (typeof data !== 'object' || data === null) return [String(data)];
  const out: string[] = [];
  for (const [key, v] of Object.entries(data)) {
    if (Array.isArray(v)) {
      out.push(`${key} (${v.length})`);
      for (const x of v) {
        if (typeof x !== 'object' || x === null) { out.push(`  ${plain(x) ?? ''}`); continue; }
        const cells = Object.entries(x as Record<string, unknown>).flatMap(([k, c]) => { const t = plain(c); return t ? [[k, t] as const] : []; });
        const lead = FIRST.flatMap((k) => cells.filter(([c]) => c === k)), rest = cells.filter(([k]) => !FIRST.includes(k));
        out.push(`  ${[...lead.map(([, t]) => t), ...rest.map(([k, t]) => `${k}: ${t}`)].slice(0, MOST).map((t) => (t.length > LONG ? `${t.slice(0, LONG - 1)}…` : t)).join('  ')}`);
      }
    } else if (plain(v) !== undefined) out.push(`${key}: ${plain(v)}`);
  }
  return out.length ? out : ['Nothing there.'];
}

/** `key=value` words, as an action takes them. `true` and `false` are yes and no. */
export function fields(words: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const w of words) {
    const at = w.indexOf('=');
    if (at < 1) throw new Error(`write ${w} as name=value`);
    const v = w.slice(at + 1);
    out[w.slice(0, at)] = v === 'true' ? true : v === 'false' ? false : v;
  }
  return out;
}
