// The local web server's API: reads at /api/<name>, writes at /api/action/<name> with the session's CSRF token and a
// fresh idempotency key. The same core services as the terminal commands answer both.
import { useCallback, useEffect, useState } from 'react';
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

export async function get<T>(name: string): Promise<T> {
  const r = await fetch('/api/' + name, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new ApiError((await r.text()) || r.statusText, r.status);
  return (await r.json()) as T;
}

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
  const send = async (): Promise<Response> => fetch('/api/action/' + name, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-onecrew-csrf': await token(), 'idempotency-key': key },
    body: JSON.stringify(body),
  });
  let r = await send();
  // A server that restarted gives this page a new token; the refused write did nothing, so it is sent once more.
  if (r.status === 403 && /CSRF/.test(await r.clone().text())) { csrf = ''; r = await send(); }
  const reply = (await r.json().catch(() => ({}))) as { error?: string; result?: T };
  if (!r.ok) throw new ApiError(reply.error || r.statusText, r.status);
  return reply.result as T;
}

/** Shows the company server's pages here, or this computer's again. Everything on the page changes, so it is loaded anew. */
export async function showCompany(on: boolean, path?: string): Promise<void> {
  await act('company-view', { on });
  location.assign('/app' + (path ?? location.pathname.replace(/^\/app/, '')));
}

export interface Loaded<T> { data: T | undefined; error: string | undefined; loading: boolean; reload: () => void }

/** Reads an endpoint, and again when `reload` is called or the key changes. */
export function useApi<T>(name: string | null): Loaded<T> {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!name) return;
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    get<T>(name).then((data) => { if (live) setState({ data, loading: false }); }, (e: Error) => { if (live) setState({ error: e.message, loading: false }); });
    return () => { live = false; };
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
