/**
 * The only way out for a browser under test (issue 395). It is a proxy on this computer that the browser sends everything
 * through, addresses of this computer too, and it opens nothing but the project's allowed origins. What a page says or
 * where it redirects changes nothing, because the browser itself has no other route.
 */
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

export interface Gate { /** What the browser is started with. */ args: string[]; address: string; /** What it was asked for and did not open, as host:port, each once. */ refused: string[]; close: () => Promise<void> }

const HOP = new Set(['proxy-connection', 'proxy-authorization', 'connection', 'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

/** What Chrome asks its maker for by itself, whatever page is open. */
const OWN = ['NetworkTimeServiceQuerying', 'SafeBrowsingHashPrefixRealTimeLookups', 'HashPrefixRealTimeLookups', 'AimServerEligibilityEnabled', 'AimEnabled', 'PreconnectToSearch'];

export async function openGate(origins: readonly string[]): Promise<Gate> {
  const allowed = new Set(origins);
  const refused: string[] = [], sockets = new Set<Socket>();
  const refuse = (where: string): void => { if (!refused.includes(where) && refused.length < 200) refused.push(where); };

  let address = '';
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = URL.canParse(req.url ?? '') ? new URL(req.url!) : undefined;
    // The browser's own questions to its maker are sent here; no page asked them, so they are not reported as refused.
    if (url?.origin === address) { res.writeHead(204); res.end(); return; }
    if (!url || url.protocol !== 'http:' || !allowed.has(url.origin)) {
      refuse(url ? `${url.hostname}:${url.port || (url.protocol === 'https:' ? 443 : 80)}` : 'unknown');
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(`${url?.origin ?? 'This address'} is not one of the addresses this test may open.`);
      return;
    }
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !HOP.has(k)));
    const up = request({ host: url.hostname.replace(/^\[|\]$/g, ''), port: url.port || 80, path: url.pathname + url.search, method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, Object.fromEntries(Object.entries(r.headers).filter(([k]) => !HOP.has(k))));
      r.pipe(res);
    });
    up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    res.on('close', () => up.destroy());
    req.pipe(up);
  });
  // Encrypted pages and web sockets ask for a line to a host and port.
  server.on('connect', (req: IncomingMessage, client: Socket) => {
    const m = /^(\[[0-9a-f:]+\]|[^:]+):(\d+)$/i.exec(req.url ?? ''), host = m?.[1] ?? '', port = Number(m?.[2]);
    const origin = m ? ['https', 'http'].map((p) => new URL(`${p}://${host}:${port}`).origin).find((o) => allowed.has(o)) : undefined;
    client.on('error', () => client.destroy());
    if (!origin) { refuse(m ? `${host}:${port}` : 'unknown'); client.end('HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n'); return; }
    const up = connect({ host: host.replace(/^\[|\]$/g, ''), port }, () => { client.write('HTTP/1.1 200 Connection established\r\n\r\n'); up.pipe(client); client.pipe(up); });
    up.on('error', () => client.destroy());
    client.on('close', () => up.destroy());
    sockets.add(up); up.on('close', () => sockets.delete(up));
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise<void>((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    address, refused,
    // Without the last rule Chrome goes straight to this computer's own addresses, past the proxy.
    args: [`--proxy-server=${address}`, '--proxy-bypass-list=<-loopback>', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-background-networking', '--disable-component-update', '--no-pings',
      `--gaia-url=${address}`, `--google-base-url=${address}`, `--disable-features=${OWN.join(',')}`],
    close: () => new Promise((ok) => { for (const s of sockets) s.destroy(); server.close(() => ok()); }),
  };
}
