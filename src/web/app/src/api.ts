// The local web server's API: reads at /api/<name>, writes at /api/action/<name> with the session's CSRF token and a
// fresh idempotency key. The same core services as the terminal commands answer both.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { WhereBadge } from '../../../core/places.ts';

let csrf = '';
let allowed = new Set<string>();

/** This page is on a company server, where each person's own computer keeps the projects, agents and git pages. */
export const onHost = document.documentElement.dataset.host === '1';
/** This computer shows the company server's pages, reached through its own sign-in there. The server's address. */
export const via = document.documentElement.dataset.via;
/** The company server this computer is signed in to, and whether its pages are the ones shown. */
export interface CompanySwitch { address: string; on: boolean; problem?: string }
export interface HostInfo { ready: boolean; unlocked?: boolean; company?: string; owner?: string; github?: boolean; you?: string; authority?: string; pages?: string[]; /** Pages in the menu that open on the person's own computer. */ elsewhere?: string[] }
export interface SessionInfo { csrf: string; actions: { name: string; confirm: boolean }[]; host?: HostInfo; where?: WhereBadge; view?: CompanySwitch; /** A newer version of the product. */ update?: string }
/** Whether the signed-in person may do this here. On their own computer they may do everything. */
export const can = (action: string): boolean => !onHost || allowed.has(action);

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/** Whether the server behind this page answers: it can be stopped, or have started again and forgotten this sign-in. */
export type Reach = 'ok' | 'gone' | 'signed-out';
let reach: Reach = 'ok';
const watching = new Set<() => void>();
function reached(now: Reach): void {
  if (now === reach) return;
  reach = now;
  for (const w of watching) w();
}
export const useReach = (): Reach => useSyncExternalStore((w) => { watching.add(w); return () => watching.delete(w); }, () => reach);
export const GONE = onHost ? 'The server is not answering.' : 'OneCrew OS has stopped on this computer.';

async function ask(path: string, init: RequestInit): Promise<Response> {
  let r: Response;
  try { r = await fetch(path, init); } catch { reached('gone'); throw new ApiError(GONE, 0); }
  // What stands in front of a server answers for it while it restarts, with a page of its own.
  if (r.status === 502 || r.status === 504) { reached('gone'); throw new ApiError(GONE, 0); }
  reached(r.status === 401 ? 'signed-out' : 'ok');
  return r;
}

export async function read(name: string): Promise<string> {
  const r = await ask('/api/' + name, { headers: { accept: 'application/json' } }), text = await r.text();
  if (!r.ok) throw new ApiError(text || r.statusText, r.status);
  return text;
}
export const get = async <T>(name: string): Promise<T> => JSON.parse(await read(name)) as T;

export async function session(): Promise<SessionInfo> {
  const s = await get<SessionInfo>('session');
  csrf = s.csrf;
  allowed = new Set(s.actions.map((a) => a.name));
  return s;
}

export async function token(): Promise<string> {
  if (!csrf) await session();
  return csrf;
}

/** A write. The answer's `said` or `result` is what the person is told. */
export async function act<T = { said?: string; result?: string }>(name: string, body: Record<string, unknown>): Promise<T> {
  const key = `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const send = async (): Promise<Response> => ask('/api/action/' + name, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-onecrew-csrf': await token(), 'idempotency-key': key },
    body: JSON.stringify(body),
  });
  // An answer lost on the way is asked for once more under the same key: the server runs a key once and repeats what it said.
  let r = await send().catch(async (e: ApiError) => {
    if (e.status !== 0) throw e;
    await new Promise((ok) => setTimeout(ok, 800));
    return send().catch((again: ApiError) => { throw again.status === 0 ? new ApiError(`${GONE} This may not have been done: look before you do it again.`, 0) : again; });
  });
  // A server that restarted gives this page a new token; the refused write did nothing, so it is sent once more.
  if (r.status === 403 && /CSRF/.test(await r.clone().text())) { csrf = ''; r = await send(); }
  const text = await r.text();
  let reply: { error?: string; result?: T } = {};
  try { reply = JSON.parse(text) as typeof reply; } catch { if (!r.ok) reply = { error: text }; }
  if (!r.ok) throw new ApiError(reply.error || r.statusText || `The server answered ${r.status}.`, r.status);
  return reply.result as T;
}

/** Shows the company server's pages here, or this computer's again. Everything on the page changes, so it is loaded anew. */
export async function showCompany(on: boolean, path?: string): Promise<void> {
  await act('company-view', { on });
  location.assign('/app' + (path ?? location.pathname.replace(/^\/app/, '')));
}

export interface Loaded<T> { data: T | undefined; error: string | undefined; loading: boolean; reload: () => void }

/** How often an open page looks again. What is read from GitHub waits longer, because GitHub limits how often it is asked. */
const EVERY_MS = 10_000, GITHUB_MS = 120_000;
const readsGitHub = (name: string): boolean => /^(github|qa-pulls|pipeline|releases|governance)/.test(name);

/**
 * Reads an endpoint, and again when `reload` is called or the key changes. While the page is looked at it reads again
 * by itself, and at once when somebody comes back to it. An answer that says the same leaves the page as it is, and one
 * that fails leaves what was shown.
 */
export function useApi<T>(name: string | null): Loaded<T> {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const [tick, setTick] = useState(0);
  const last = useRef<{ name: string | null; text?: string; at: number }>({ name: null, at: 0 });
  useEffect(() => {
    if (!name) return;
    let live = true, busy = false;
    if (last.current.name !== name) last.current = { name, at: 0 };
    const load = async (quiet: boolean): Promise<void> => {
      if (busy) return;
      busy = true;
      try {
        const text = await read(name);
        if (live && (!quiet || text !== last.current.text)) setState({ data: JSON.parse(text) as T, loading: false });
        if (live) last.current.text = text;
      } catch (e) {
        // The next answer is shown even when it says what the last one did, because now the error is what is on the page.
        if (live && !quiet) { last.current.text = undefined; setState({ error: (e as Error).message, loading: false }); }
      }
      last.current.at = Date.now();
      busy = false;
    };
    const every = readsGitHub(name) ? GITHUB_MS : EVERY_MS;
    const again = (): void => { if (document.visibilityState === 'visible' && Date.now() - last.current.at >= every - 500) void load(true); };
    setState((s) => ({ ...s, loading: true }));
    void load(false);
    const timer = setInterval(again, EVERY_MS);
    // Somebody who comes back sees what is there now; a server that was gone is asked at once.
    const back = (): void => { if (document.visibilityState === 'visible' && (reach !== 'ok' || Date.now() - last.current.at >= Math.min(every, 2_000))) void load(true); };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    return () => { live = false; clearInterval(timer); document.removeEventListener('visibilitychange', back); window.removeEventListener('focus', back); };
  }, [name, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data: state.data, error: state.error, loading: state.loading, reload };
}

export const when = (t: string | number) => {
  const d = new Date(t);
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)} h ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
};
