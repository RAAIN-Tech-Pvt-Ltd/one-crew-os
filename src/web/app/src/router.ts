// A small router over the History API: the app lives under /app, and each page has its own address.
import { useSyncExternalStore } from 'react';

export const BASE = '/app';
const listeners = new Set<() => void>();
const notify = () => { for (const l of listeners) l(); };
window.addEventListener('popstate', notify);

/** `replace` leaves no step to come back to, for an address that only leads on. */
export function navigate(to: string, replace = false): void {
  const url = to.startsWith(BASE) ? to : BASE + to;
  if (url === location.pathname + location.search) return;
  if (replace) history.replaceState(null, '', url); else history.pushState(null, '', url);
  notify();
}

export interface Location { path: string; query: URLSearchParams }
let cached: { key: string; loc: Location } | undefined;
const snapshot = (): Location => {
  const key = location.pathname + location.search;
  if (cached?.key !== key) {
    const path = location.pathname.startsWith(BASE) ? location.pathname.slice(BASE.length) || '/' : location.pathname;
    cached = { key, loc: { path: path === '/' ? '/inbox' : path.replace(/\/$/, ''), query: new URLSearchParams(location.search) } };
  }
  return cached.loc;
};

export function useLocation(): Location {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, snapshot);
}

export function setQuery(name: string, value: string): void {
  const q = new URLSearchParams(location.search);
  if (value) q.set(name, value); else q.delete(name);
  const s = q.toString();
  navigate(location.pathname + (s ? '?' + s : ''));
}
