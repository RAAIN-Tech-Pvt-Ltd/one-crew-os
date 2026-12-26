// What a scanner or a broken link asks for gets an answer from every server, and the server keeps answering.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { requestAddress } from '../src/core/request-address.ts';
import { waitForReturn } from '../src/core/social/loopback.ts';
import { WebHost } from '../src/web/server.ts';

const ask = (port: number, path: string): Promise<number> => new Promise((done, fail) => {
  const r = request({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}` }, timeout: 5000 }, (res) => { res.resume(); done(res.statusCode!); });
  r.on('timeout', () => r.destroy(new Error(`${path} was not answered`))).on('error', fail).end();
});
const ODD = ['//', '///x', '/%', '/%zz', '/a/%E0%A4%A', 'http://evil.test/x', '*'];

test('an address is read on this server\'s own origin, or is none', () => {
  const at = 'https://crew.acme.test';
  assert.equal(requestAddress({ url: '//evil.test/x' }, at)!.origin, at, 'it never leads elsewhere');
  assert.equal(requestAddress({ url: '/a%20b?q=1' }, at)!.pathname, '/a%20b');
  for (const url of ['/%zz', 'http://evil.test/', '*', '']) assert.equal(requestAddress({ url }, at), null, url);
});

test('the web screen answers odd addresses and keeps working', async () => {
  const host = new WebHost({ endpoints: { fine: () => ({ ok: true }) } });
  const port = (await host.start()).port!;
  try {
    for (const p of ODD) { const s = await ask(port, p); assert.ok(s >= 400 && s < 500 || s === 302, `${p}: ${s}`); }
    assert.equal(await ask(port, '/api/fine'), 401, 'still answering');
  } finally { await host.stop(); }
});

test('a stray address does not end the wait for a sign-in', async () => {
  let up!: () => void;
  const ready = new Promise<void>((r) => { up = r; });
  const done = waitForReturn('http://127.0.0.1:18431/back', async () => 'in', { said: (s) => s, ready: () => up() });
  await ready;
  for (const p of ODD) assert.equal(await ask(18431, p), 404, p);
  assert.equal(await ask(18431, '/back?state=1'), 200);
  assert.equal(await done, 'in');
});

test('every server reads the address this way', () => {
  const root = join(import.meta.dirname, '..');
  for (const f of ['src/web/server.ts', 'src/web/hosted.ts', 'src/core/hub/server.ts', 'src/core/social/loopback.ts']) {
    const text = readFileSync(join(root, f), 'utf8');
    assert.match(text, /requestAddress\(req, /, f);
    assert.doesNotMatch(text, /url = new URL\(req\.url/, f);
  }
});
