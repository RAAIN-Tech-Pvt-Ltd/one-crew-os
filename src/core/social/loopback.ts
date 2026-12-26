/** The one request a platform's sign-in page sends back to this computer, taken by a listener that lives only for it. */
import { requestAddress } from '../request-address.ts';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';

const page = (title: string, text: string): string => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>body{font:16px/1.5 system-ui;margin:20vh auto;max-width:32rem;padding:0 1rem;color-scheme:light dark}</style><h1>${title}</h1><p>${text}</p>`;
const esc = (t: string): string => t.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Waits for the return address, hands it to `finish` and shows the person what came of it. Only this computer can reach
 * it. A request that is not the return is answered and ignored, so a stray one cannot end the wait.
 */
export function waitForReturn<T>(redirect: string, finish: (address: string) => Promise<T>, o: { said: (r: T) => string; ms?: number; ready?: () => void }): Promise<T> {
  const at = new URL(redirect);
  return new Promise((done, fail) => {
    let taken = false;
    const server = createServer((req, res) => {
      const url = requestAddress(req, at.origin);
      const answer = (status: number, title: string, text: string): void => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" }); res.end(page(title, esc(text))); };
      if (!url || req.method !== 'GET' || url.pathname !== at.pathname || !url.searchParams.has('state') || taken) { answer(404, 'Nothing here', 'This page is only for the return from a sign-in.'); return; }
      taken = true;
      finish(url.href).then((r) => { answer(200, 'Connected', `${o.said(r)} You can close this page.`); stop(); done(r); }, (e: Error) => { answer(400, 'Not connected', e.message); stop(); fail(e); });
    });
    const timer = setTimeout(() => { stop(); fail(new Error('nobody finished the sign-in in time; start again')); }, o.ms ?? 10 * 60_000);
    const stop = (): void => { clearTimeout(timer); server.close(); setTimeout(() => server.closeAllConnections(), 500).unref(); };
    server.on('error', (e: NodeJS.ErrnoException) => { clearTimeout(timer); fail(e.code === 'EADDRINUSE' ? new Error(`port ${at.port} is taken, so the sign-in cannot come back here; close what uses it, or use --paste`) : e); });
    server.listen(Number(at.port), '127.0.0.1', () => o.ready?.());
  });
}

/** Opens an address in the person's browser. Not through `cmd`, which would cut it at the first `&`. */
export function openAddress(url: string): void {
  const [cmd, args]: [string, string[]] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => undefined);
  child.unref();
}
