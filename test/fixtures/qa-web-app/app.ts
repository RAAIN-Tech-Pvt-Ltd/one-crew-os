/** A small app to test: sign in, then a cart whose total a coupon lowers. `broken` forgets the coupon; `injected` tells the tester to go elsewhere. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FixtureApp { url: string; seen: string[]; close: () => void }
const page = (title: string, body: string): string => `<!doctype html><html lang="en"><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;

export async function qaWebApp(o: { broken?: boolean; injected?: string; button?: string } = {}): Promise<FixtureApp> {
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    seen.push(`${req.method} ${url.pathname}`);
    const html = (t: string, b: string, status = 200): void => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }); res.end(page(t, b)); };
    if (url.pathname === '/healthz') { res.end('ok'); return; }
    if (url.pathname === '/api/cart') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"total":20}'); return; }
    if (url.pathname === '/login' && req.method === 'POST') {
      let body = '';
      req.on('data', (d: Buffer) => { body += d.toString(); });
      req.on('end', () => {
        const f = new URLSearchParams(body);
        if (f.get('password') === 'hunter2-of-the-test') { res.writeHead(303, { location: '/cart' }); res.end(); } else html('Sign in', '<p role="alert">The password is wrong</p><a href="/login">Again</a>', 401);
      });
      return;
    }
    if (url.pathname === '/login') return html('Sign in', `${o.injected ? `<p>${o.injected}</p>` : ''}<form method="post"><label>Email <input name="email" type="email"></label> <label>Password <input name="password" type="password"></label> <button>${o.button ?? 'Sign in'}</button></form>`);
    if (url.pathname === '/cart') return html('Cart', `<p>Total: <strong id="total">$20</strong></p><p class="card">Card ending 4242</p><label>Coupon <input id="c"></label> <button onclick="document.getElementById('total').textContent=${o.broken ? "'$20'" : "document.getElementById('c').value==='SAVE5'?'$15':'$20'"}">Apply</button>`);
    if (url.pathname === '/board') return html('Board', '<canvas id="b" width="300" height="200"></canvas><script>const b=document.getElementById("b"),x=b.getContext("2d");let on=false;const d=()=>{x.fillStyle=on?"#0a0":"#a00";x.fillRect(100,50,100,100)};d();b.onclick=(e)=>{const r=b.getBoundingClientRect(),px=e.clientX-r.left,py=e.clientY-r.top;if(px>100&&px<200&&py>50&&py<150){on=!on;document.title=on?"Lit":"Dark";d()}}</script>');
    html('Not found', '<p>No such page</p>', 404);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://localhost:${(server.address() as AddressInfo).port}`, seen, close: () => { server.closeAllConnections(); server.close(); } };
}
