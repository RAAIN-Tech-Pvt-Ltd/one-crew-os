import { createServer } from 'node:http';
import { total } from './price.mjs';

const basket = [{ name: 'Mug', cents: 1200, count: 2 }, { name: 'Tea', cents: 600, count: 1 }];
const port = Number(process.env.PORT ?? 4100);

createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname !== '/total') { res.writeHead(404).end(); return; }
  const discount = Number(url.searchParams.get('discount') ?? 0);
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ basket, cents: total(basket, discount) }));
}).listen(port, '127.0.0.1', () => console.log(`api: http://localhost:${port}/total`));
