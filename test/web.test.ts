// The local web is localhost-only and token-gated: a person who is not invited reads nothing.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { after, test } from 'node:test';
import { commandList } from '../src/ui/commands.ts';
import { WebHost } from '../src/web/server.ts';

const data = { status: () => ({ root: '/w', entries: [], projects: [{ name: 'web' }] }) };

/** An unread response body keeps the connection pool alive; every response that is not read gets drained. */
const drain = async (r: Promise<Response> | Response): Promise<Response> => { const res = await r; await res.arrayBuffer(); return res; };

test('the local web signs in by token, serves only its own endpoints, and stops', async () => {
  const host = new WebHost({ endpoints: data });
  const started = await host.start();
  assert.ok(started.url!.includes('/login?token='), 'the printed link carries the sign-in token');

  const base = `http://127.0.0.1:${started.port}`;

  // no session: the shell and the data are refused
  const shell = await drain(fetch(base + '/'));
  assert.equal(shell.status, 401);
  const denied = await drain(fetch(base + '/api/status'));
  assert.equal(denied.status, 401);

  // wrong token: refused
  const wrong = await drain(fetch(base + '/login?token=nope'));
  assert.equal(wrong.status, 403);

  // right token: a session cookie, and the token is one-time
  const token = started.url!.split('token=')[1]!;
  const ok = await fetch(base + '/login?token=' + token, { redirect: 'manual' });
  await ok.arrayBuffer();
  assert.equal(ok.status, 303);
  const cookie = (ok.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  assert.match(cookie, /^onecrew_web=/);
  const reuse = await drain(fetch(base + '/login?token=' + token));
  assert.equal(reuse.status, 403, 'the token signs in once');
  for (const none of ['/login', '/login?token=']) assert.equal((await drain(fetch(base + none, { redirect: 'manual' }))).status, 403, `${none} signs nobody in after the token was used`);

  // with the session: the shell and the data answer
  const page = await fetch(base + '/', { headers: { cookie } });
  assert.equal(page.status, 200);
  const text = await page.text(), once = /<script nonce="([\w-]+)">/.exec(text)![1]!;
  assert.match(text, /OneCrew OS/);
  assert.ok(page.headers.get('content-security-policy')!.includes(`script-src 'nonce-${once}'`), 'only the page\'s own script runs');
  assert.deepEqual([page.headers.get('x-content-type-options'), page.headers.get('referrer-policy')], ['nosniff', 'same-origin']);
  const view = await fetch(base + '/api/status', { headers: { cookie } });
  assert.equal(view.status, 200);
  const body = (await view.json()) as { root: string; projects: { name: string }[] };
  assert.equal(body.root, '/w');
  assert.deepEqual(body.projects.map((p: { name: string }) => p.name), ['web']);

  // nothing else is served
  const other = await drain(fetch(base + '/api/anything', { headers: { cookie } }));
  assert.equal(other.status, 404);
  const post = await drain(fetch(base + '/', { method: 'POST', headers: { cookie } }));
  assert.equal(post.status, 405);

  const stopped = await host.stop();
  assert.equal(stopped.running, false);
  const after = await fetch(base + '/').then(drain, (err: Error & { code?: string }) => err);
  assert.ok(after instanceof Error, 'the server is closed');
});

test('the local web listens on 127.0.0.1 only', async () => {
  const host = new WebHost({ endpoints: data });
  const started = await host.start();
  // a different loopback address must not reach it: the server is bound to 127.0.0.1, not to every interface
  const outside = await new Promise<string>((resolve, reject) => {
    const s = connect(started.port!, '127.0.0.2');
    s.once('connect', () => { s.destroy(); resolve('reachable'); });
    s.once('error', (err) => reject(err));
    setTimeout(() => { s.destroy(); reject(new Error('timeout')); }, 3000);
  }).then(() => 'reachable', () => 'refused');
  assert.equal(outside, 'refused', 'another interface cannot reach the local web');
  await host.stop();
});

test('the commands endpoint serves the engine catalogue', async () => {
  const host = new WebHost({ endpoints: { ...data, commands: () => commandList() } });
  const started = await host.start();
  const base = `http://127.0.0.1:${started.port}`;
  const signIn = await fetch(base + '/login?token=' + started.url!.split('token=')[1]!, { redirect: 'manual' });
  await signIn.arrayBuffer();
  const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const res = await fetch(base + '/api/commands', { headers: { cookie } });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { command: string; description: string }[];
  assert.ok(body.length > 30, 'the catalogue has the real commands');
  assert.ok(body.some((c) => c.command === 'start' && /start/i.test(c.description)));
  assert.ok(body.some((c) => c.command === 'ui' && /browser/i.test(c.description)), 'the local web is listed');
  await host.stop();
});

/** Signs in and returns the cookie and the session's CSRF token. */
async function signedIn(host: WebHost): Promise<{ base: string; cookie: string; csrf: string; port: number; url: string }> {
  const started = await host.start();
  const base = `http://127.0.0.1:${started.port}`;
  const r = await fetch(base + '/login?token=' + started.url!.split('token=')[1]!, { redirect: 'manual' });
  await r.arrayBuffer();
  const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const s = (await (await fetch(base + '/api/session', { headers: { cookie } })).json()) as { csrf: string };
  return { base, cookie, csrf: s.csrf, port: started.port!, url: started.url! };
}

/** A request with exact control of the Host and Origin headers, which fetch will not always let a script set. */
function raw(port: number, headers: Record<string, string>, path = '/api/status', method = 'GET', body?: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('a bad Host header and a bad Origin header are both rejected', async () => {
  const host = new WebHost({ endpoints: data });
  const { cookie, port } = await signedIn(host);
  try {
    const good = await raw(port, { cookie, host: `127.0.0.1:${port}` });
    assert.equal(good.status, 200);
    const alias = await raw(port, { cookie, host: `localhost:${port}` });
    assert.equal(alias.status, 200, 'localhost is the same machine');
    const rebinding = await raw(port, { cookie, host: `attacker.example:${port}` });
    assert.equal(rebinding.status, 421, 'a rebound DNS name is refused even with a valid cookie');
    const noPort = await raw(port, { cookie, host: '127.0.0.1' });
    assert.equal(noPort.status, 421);
    const foreign = await raw(port, { cookie, host: `127.0.0.1:${port}`, origin: 'https://evil.example' });
    assert.equal(foreign.status, 403, 'a foreign Origin is refused');
    const same = await raw(port, { cookie, host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` });
    assert.equal(same.status, 200);
  } finally { await host.stop(); }
});

test('a second start returns the running address, not a second server, and a working sign-in link', async () => {
  const host = new WebHost({ endpoints: data });
  try {
    const first = await host.start();
    const second = await host.start();
    assert.equal(second.port, first.port, 'one server');
    assert.ok(second.url!.startsWith(`http://127.0.0.1:${first.port}/login?token=`));
    const token = second.url!.split('token=')[1]!;
    assert.ok(token.length > 10, 'the link carries a usable token');
    const r = await fetch(second.url!, { redirect: 'manual' });
    await r.arrayBuffer();
    assert.equal(r.status, 303, 'the second link signs in');
  } finally { await host.stop(); }
});

test('a write needs the session, the Origin, the CSRF token, JSON and an idempotency key; it runs once and is audited', async () => {
  const calls: unknown[] = [];
  const audit: { action: string; outcome: string }[] = [];
  const host = new WebHost({
    endpoints: data,
    actions: {
      ping: { run: (b) => { calls.push(b); return { n: calls.length }; } },
      stop: { confirm: true, run: () => 'stopped' },
      boom: { run: () => { throw new Error('nope'); } },
    },
    audit: (e) => audit.push(e),
  });
  const { base, cookie, csrf } = await signedIn(host);
  const good = { cookie, origin: base, 'x-onecrew-csrf': csrf, 'content-type': 'application/json', 'idempotency-key': 'key-0001-aaaa' };
  const post = (name: string, headers: Record<string, string>, body: unknown = {}) =>
    drain(fetch(`${base}/api/action/${name}`, { method: 'POST', headers, body: JSON.stringify(body) }));
  try {
    assert.equal((await post('ping', { ...good, cookie: '' })).status, 401, 'no session');
    const { origin: _o, ...noOrigin } = good;
    assert.equal((await post('ping', noOrigin)).status, 403, 'no Origin');
    assert.equal((await post('ping', { ...good, 'x-onecrew-csrf': 'wrong' })).status, 403, 'wrong CSRF token');
    assert.equal((await post('ping', { ...good, 'content-type': 'text/plain' })).status, 415, 'not JSON');
    assert.equal((await post('ping', { ...good, 'idempotency-key': '' })).status, 400, 'no idempotency key');
    assert.equal((await post('missing', good)).status, 404, 'unknown action');
    assert.equal((await drain(fetch(`${base}/api/action/ping`, { method: 'POST', headers: good, body: '[1]' }))).status, 400, 'body is not an object');
    const big = await drain(fetch(`${base}/api/action/ping`, { method: 'POST', headers: good, body: JSON.stringify({ x: 'a'.repeat(20000) }) }));
    assert.equal(big.status, 413, 'body over the limit');
    assert.deepEqual(calls, [], 'no refused request ran the action');

    const first = await fetch(`${base}/api/action/ping`, { method: 'POST', headers: good, body: JSON.stringify({ a: 1 }) });
    assert.equal(first.status, 200);
    const again = await fetch(`${base}/api/action/ping`, { method: 'POST', headers: good, body: JSON.stringify({ a: 1 }) });
    assert.deepEqual(await again.json(), await first.json(), 'the same key returns the stored answer');
    assert.equal(calls.length, 1, 'and does not run the action twice');
    const fresh = await post('ping', { ...good, 'idempotency-key': 'key-0002-bbbb' });
    assert.equal(fresh.status, 200);
    assert.equal(calls.length, 2, 'a new key runs it again');

    assert.equal((await post('stop', { ...good, 'idempotency-key': 'key-0003-cccc' })).status, 409, 'a sensitive action needs confirm');
    assert.equal((await post('stop', { ...good, 'idempotency-key': 'key-0004-dddd' }, { confirm: true })).status, 200);
    assert.equal((await post('boom', { ...good, 'idempotency-key': 'key-0005-eeee' })).status, 500);
    assert.deepEqual(audit.map((e) => `${e.action}:${e.outcome}`), ['ping:ok', 'ping:ok', 'stop:unconfirmed', 'stop:ok', 'boom:error']);
  } finally { await host.stop(); }
});

test('the page escapes values it shows', () => {
  // the shell builds HTML from workspace data; every interpolated value must pass through esc()
  const src = readFileSync(new URL('../src/web/server.ts', import.meta.url), 'utf8');
  const script = src.slice(src.indexOf('<script nonce='), src.indexOf('</script>'));
  assert.match(script, /const esc = /);
  const raw = script.match(/\b(?:c|e|p|j|s)\.(?:command|description|state|name|project|root|stop|id|at|control)\b/g) ?? [];
  const unescaped = script.split('\n').flatMap((line) => (line.match(/'\s*\+\s*\(?(?:c|e|p|j|s)\.(?!last\b)\w+(?!\w|\s*(?:===|\?))/g) ?? []).filter((m) => !/esc\(/.test(m)));
  assert.ok(raw.length > 5, 'the shell reads the fields it shows');
  assert.deepEqual(unescaped, [], 'no field is concatenated into HTML without esc()');
});

test('the tab icon is served', async () => {
  const host = new WebHost({ endpoints: data });
  const started = await host.start();
  try {
    const icon = await drain(fetch(`http://127.0.0.1:${started.port}/favicon.ico`));
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get('content-type'), 'image/png');
  } finally { await host.stop(); }
});

// On Windows, force-exit while fetch's sockets are still closing can trip an assertion inside libuv.
after(() => new Promise((done) => setTimeout(done, 500)));
