/** Reaching the app under test: ready or refused with the reason, no way out but the allowed origins, secrets by name. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Cdp, findBrowser, launch } from '../src/core/browser.ts';
import type { Case } from '../src/core/qa/cases.ts';
import { openGate } from '../src/core/qa/gate.ts';
import { qaCommand } from '../src/core/qa/cli.ts';
import { prepare, type PrepareIO } from '../src/core/qa/prepare.ts';
import { qaSettings } from '../src/core/qa/settings.ts';
import { askHealth } from '../src/core/services/health.ts';
import { repo } from './module-helpers.ts';

const servers: Server[] = [];
after(() => { for (const s of servers) { s.closeAllConnections(); s.close(); } });
async function serve(answer: (path: string) => { status?: number; body?: string; headers?: Record<string, string> }): Promise<{ url: string; seen: string[] }> {
  const seen: string[] = [];
  const s = createServer((req, res) => { seen.push(req.url!); const a = answer(req.url!); res.writeHead(a.status ?? 200, { 'content-type': 'text/html', ...a.headers }); res.end(a.body ?? 'ok'); });
  servers.push(s);
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  return { url: `http://localhost:${(s.address() as AddressInfo).port}`, seen };
}
const one = (o: Partial<Case> = {}): Case => ({ id: 'c', name: 'c', target: 'web', start: '/', needs: [], steps: ['x'], expect: ['y'], checks: [], tags: [], ...o });
function io(project: object, o: Partial<PrepareIO> = {}): PrepareIO & { said: string[] } {
  const root = mkdtempSync(join(tmpdir(), 'qa-prep-')), said: string[] = [];
  mkdirSync(join(root, '.onecrew'));
  writeFileSync(join(root, '.onecrew', 'qa.json'), JSON.stringify({ version: 1, projects: { web: project } }));
  return { root, settings: qaSettings(root), folder: () => undefined, env: { ...process.env }, log: (t) => said.push(t), everyMs: 20, said, ...o };
}

test('a run waits for the health probe, and fails with the reason when its time is up', async () => {
  let asked = 0;
  const app = await serve((p) => (p === '/healthz' && ++asked > 3 ? {} : { status: 503 }));
  const good = io({ url: app.url, health: '/healthz', timeoutSec: 5 });
  const r = await prepare(good, undefined, [one()]);
  assert.equal(asked, 4);
  assert.match(good.said.join(), /healthz answers 200/);
  await r.close();
  const bad = await serve(() => ({ status: 503 }));
  await assert.rejects(prepare(io({ url: bad.url, health: '/healthz', timeoutSec: 0.1 }), undefined, [one()]), /web did not get ready in 0\.1 seconds: .*\/healthz answers 503/);
  await assert.rejects(prepare(io({ url: 'http://localhost:9', timeoutSec: 0.05 }), undefined, [one()]), /does not answer/);
});

test('a service with a port alone is asked by connecting, and one with neither is unknown', async () => {
  const s = await serve(() => ({}));
  assert.equal((await askHealth({ port: Number(new URL(s.url).port) })).health, 'ok');
  assert.equal((await askHealth({ port: 9 })).health, 'failing');
  assert.equal((await askHealth({})).health, 'unknown');
});

test('what the cases need is started, and only that is stopped again, also when the app never answers', async () => {
  const app = await serve(() => ({}));
  const did: string[] = [];
  const services = { running: async () => ['api'], start: async (n: string[]) => { did.push(`start ${n}`); }, stop: async (n: string[]) => { did.push(`stop ${n}`); } };
  await (await prepare(io({ url: app.url }, { services }), undefined, [one({ needs: ['web', 'api'] })])).close();
  assert.deepEqual(did, ['start web', 'stop web']);
  did.length = 0;
  await assert.rejects(prepare(io({ url: 'http://localhost:9', timeoutSec: 0.05 }, { services }), undefined, [one({ needs: ['web'] })]));
  assert.deepEqual(did, ['start web', 'stop web']);
  await assert.rejects(prepare(io({ url: app.url }), undefined, [one({ needs: ['web'] })]), /no workspace here to start them from/);
});

const through = (gate: string, url: string): Promise<{ status: number; body: string }> => new Promise((ok, no) => {
  const g = new URL(gate);
  request({ host: g.hostname, port: g.port, path: url, headers: { host: new URL(url).host } }, (r) => { let b = ''; r.on('data', (d: Buffer) => { b += d.toString(); }); r.on('end', () => ok({ status: r.statusCode!, body: b })); }).on('error', no).end();
});
const line = (gate: string, target: string): Promise<string> => new Promise((ok, no) => {
  const g = new URL(gate), s = connect(Number(g.port), g.hostname, () => s.write(`CONNECT ${target} HTTP/1.1\r\nhost: ${target}\r\n\r\n`));
  s.once('data', (d) => { ok(d.toString().split('\r\n')[0]!); s.destroy(); }); s.once('error', no);
});

test('the gate opens the allowed origins and nothing else', async (t) => {
  const app = await serve(() => ({ body: 'the app' })), other = await serve(() => ({ body: 'secret' }));
  const gate = await openGate([app.url]);
  t.after(() => gate.close());
  assert.deepEqual(await through(gate.address, `${app.url}/a?b=1`), { status: 200, body: 'the app' });
  assert.deepEqual(app.seen, ['/a?b=1']);
  assert.equal((await through(gate.address, `${other.url}/`)).status, 403);
  assert.match(await line(gate.address, new URL(app.url).host), / 200 /);
  assert.match(await line(gate.address, new URL(other.url).host), / 403 /);
  assert.match(await line(gate.address, 'example.com:443'), / 403 /);
  assert.deepEqual([other.seen, gate.refused], [[], [new URL(other.url).host, 'example.com:443']]);
});

const exe = findBrowser();
test('a browser behind the gate cannot load another origin, by address, redirect or script', { skip: exe ? false : 'no Chrome, Chromium or Edge here' }, async () => {
  const other = await serve(() => ({ body: 'elsewhere' }));
  const app = await serve((p) => (p === '/away' ? { status: 302, headers: { location: `${other.url}/landed` } } : { body: `<title>app</title><img src="${other.url}/pixel"><script>fetch('${other.url}/fetch',{mode:'no-cors'}).catch(()=>{});new WebSocket('${other.url.replace('http', 'ws')}/socket')</script>` }));
  const gate = await openGate([app.url]);
  const b = await launch(exe!, { args: gate.args });
  try {
    const cdp = await Cdp.open(b.ws);
    const { targetId } = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
    await cdp.send('Page.enable', {}, sessionId);
    const text = async (url: string): Promise<string> => {
      const loaded = cdp.once('Page.loadEventFired', 10_000);
      await cdp.send('Page.navigate', { url }, sessionId);
      await loaded;
      return ((await cdp.send('Runtime.evaluate', { expression: 'document.title + document.body.innerText' }, sessionId)).result as { value: string }).value;
    };
    assert.match(await text(app.url), /^app/);
    assert.doesNotMatch(await text(`${app.url}/away`), /elsewhere/);
    assert.doesNotMatch(await text(`${other.url}/direct`), /elsewhere/);
    cdp.close();
  } finally { await b.close(); await gate.close(); }
  assert.deepEqual(other.seen, []);
  assert.deepEqual(gate.refused, [new URL(other.url).host]);
});

test('test accounts are read from the environment by name, and a value in the settings is refused', async () => {
  const app = await serve(() => ({}));
  const project = { url: app.url, accounts: { user: { email: 'QA_EMAIL', password: 'QA_PASSWORD' } }, data: { users: 'node -e "require(\'fs\').writeFileSync(process.env.OUT,\'x\')"', broken: 'node -e "console.error(\'no database\');process.exit(3)"' } };
  await assert.rejects(prepare(io(project, { env: { QA_EMAIL: 'a@b.c' } }), undefined, [one()]), /no value for user.password \(QA_PASSWORD\)/);
  const out = join(mkdtempSync(join(tmpdir(), 'qa-out-')), 'seeded');
  const r = await prepare(io(project, { env: { ...process.env, QA_EMAIL: 'a@b.c', QA_PASSWORD: 'hunter2', OUT: out } }), undefined, [one({ data: 'users' })]);
  assert.deepEqual(r.secrets, { USER_EMAIL: 'a@b.c', USER_PASSWORD: 'hunter2' });
  await r.load(one({ data: 'users' }));
  assert.equal(readFileSync(out, 'utf8'), 'x');
  await assert.rejects(r.load(one({ data: 'broken' })), /'broken' did not load: no database/);
  await r.close();
  await assert.rejects(prepare(io({ url: app.url }), undefined, [one({ data: 'users' })]), /has no command for it/);
  assert.throws(() => io({ url: app.url, accounts: { user: { password: 'hunter2' } } }), /name of an environment variable, never the value/);
});

test('a live address is reached only when the settings name it', () => {
  assert.throws(() => io({ url: 'https://acme.dev' }), /is not on this computer; name https:\/\/acme\.dev under allowedOrigins too/);
  assert.equal(io({ url: 'https://acme.dev', allowedOrigins: ['https://acme.dev'] }).settings.projects.web!.url, 'https://acme.dev');
  assert.throws(() => io({ url: 'http://localhost:1', allowedOrigins: ['https://acme.dev/login'] }), /must be an origin alone/);
  assert.throws(() => io({ url: 'file:///etc/passwd' }), /not an http or https/);
  assert.throws(() => io({ url: 'http://localhost:1', alowedOrigins: [] }), /alowedOrigins is not known/);
});

test('where an app answers is said by a command and written into the file beside what stands there', async () => {
  const root = repo({ 'README.md': 'x\n', '.onecrew/qa.json': JSON.stringify({ version: 1, projects: { web: { url: 'http://localhost:3000', health: '/ok' } } }) }), out: string[] = [];
  const qa = (...a: string[]) => qaCommand(a, root, { out: (t) => out.push(t) });
  assert.equal(await qa('app', '--start', 'npm run dev'), 0);
  assert.equal(await qa('app', 'shop', '--url', 'https://staging.shop.test'), 0);
  const s = qaSettings(root);
  assert.deepEqual([s.projects.web!.url, s.projects.web!.health, s.projects.web!.pulls], ['http://localhost:3000', '/ok', { start: 'npm run dev' }]);
  assert.deepEqual(s.projects.shop!.allowedOrigins, ['https://staging.shop.test'], 'naming an address elsewhere allows it, and only it');
  assert.equal(await qa('app', 'shop', '--url', 'ftp://shop.test'), 1);
  assert.equal(await qa('app', '--url', 'http://localhost:1'), 1);
  assert.match(out.at(-1)!, /say which project it is: web, shop/);
  out.length = 0;
  assert.equal(await qa('app'), 0);
  assert.deepEqual(out, ["web  http://localhost:3000   a pull request's copy: npm run dev", 'shop  https://staging.shop.test']);
});
