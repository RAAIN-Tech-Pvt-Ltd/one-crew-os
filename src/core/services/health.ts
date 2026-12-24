/**
 * Whether a service answers (ADR 0007). It is asked, never inferred from its process: one nobody asked is `unknown`.
 * A service with an address is asked over HTTP; one with a port alone, such as a database, is only connected to.
 */
import { connect } from 'node:net';

export type Health = 'ok' | 'failing' | 'unknown';
export interface Asked { health: Health; /** What came back, or why nothing did. */ why: string }

/** `healthPath` is asked for a page that says the service is well, so only a success counts; an address alone counts with any answer below 500. */
export async function askHealth(o: { url?: string; healthPath?: string; port?: number }, timeoutMs = 3000): Promise<Asked> {
  if (o.url) {
    const url = o.healthPath ? new URL(o.healthPath, o.url).href : o.url;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
      await r.body?.cancel();
      return (o.healthPath ? r.status < 400 : r.status < 500) ? { health: 'ok', why: `${url} answers ${r.status}` } : { health: 'failing', why: `${url} answers ${r.status}` };
    } catch (e) { const c = (e as { cause?: { code?: string } }).cause?.code; return { health: 'failing', why: `${url} does not answer${c ? ` (${c})` : ''}` }; }
  }
  if (o.port === undefined) return { health: 'unknown', why: 'it declares no port and no address' };
  return new Promise((resolve) => {
    const s = connect({ host: 'localhost', port: o.port! });
    const end = (health: Health, why: string): void => { s.destroy(); resolve({ health, why }); };
    s.setTimeout(timeoutMs, () => end('failing', `port ${o.port} does not answer`));
    s.once('connect', () => end('ok', `port ${o.port} is open`));
    s.once('error', () => end('failing', `nothing listens on port ${o.port}`));
  });
}

/** Asks until it is well or the time is up; the last answer says why it is not. */
export async function waitHealthy(ask: () => Promise<Asked>, o: { timeoutMs: number; everyMs?: number; stopped?: () => boolean }): Promise<Asked> {
  const until = Date.now() + o.timeoutMs;
  for (;;) {
    const a = await ask();
    if (a.health !== 'failing' || Date.now() >= until || o.stopped?.()) return a;
    await new Promise((r) => setTimeout(r, Math.min(o.everyMs ?? 1000, Math.max(1, until - Date.now()))));
  }
}
