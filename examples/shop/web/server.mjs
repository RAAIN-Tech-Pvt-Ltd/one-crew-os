import { createServer } from 'node:http';
import { page } from './page.mjs';

const port = Number(process.env.PORT ?? 4000);
const api = process.env.API ?? 'http://localhost:4100';

createServer(async (req, res) => {
  try {
    const order = await (await fetch(`${api}/total`)).json();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page(order));
  } catch {
    res.writeHead(502, { 'content-type': 'text/plain' }).end('The api is not running. Start it first.');
  }
}).listen(port, '127.0.0.1', () => console.log(`web: http://localhost:${port}`));
