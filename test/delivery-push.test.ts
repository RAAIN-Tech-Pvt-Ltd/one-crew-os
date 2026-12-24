import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deliverCommand } from '../src/core/delivery/cli.ts';
import { postSync, pushNote, sendPushNote, type PostSync } from '../src/core/delivery/push.ts';
import { BUILT, checkConfig, deliver, readLog, type Config, type Message, type Seams, type Target } from '../src/core/delivery/router.ts';

const tmp = (p: string): string => mkdtempSync(join(tmpdir(), `crew-push-${p}-`));
const msg = (o: Partial<Message> = {}): Message => ({ key: 'k1', source: 'qa', kind: 'finding', severity: 'high', title: 'Checkout test fails', scopes: ['company'], item: 'I-0001', link: 'https://example.test/run/7', ...o });
const target: Target = { name: 'phone', kind: 'push', hub: 'hub.example.com' };
const signedIn = (): string => {
  const home = tmp('home');
  mkdirSync(join(home, 'hub', 'remote'), { recursive: true });
  writeFileSync(join(home, 'hub', 'remote', 'hub.example.com.session'), 'sess-1\n');
  return home;
};

test('push is a built target that names the hub by its host name', () => {
  assert.ok((BUILT as readonly string[]).includes('push'));
  const c = (t: Target): string[] => checkConfig({ version: 1, targets: [t], rules: [] });
  assert.deepEqual(c(target), []);
  assert.deepEqual(c({ ...target, hub: 'hub.example.com:8443' }), []);
  assert.match(c({ name: 'phone', kind: 'push' }).join(), /needs --hub/);
  assert.match(c({ ...target, hub: 'localhost' }).join(), /needs --hub/);
  assert.match(c({ ...target, hub: 'https://hub.example.com' }).join(), /needs --hub|looks like a secret or an address/);
  const root = tmp('root'); const home = tmp('home');
  const out: string[] = [];
  const run = (a: string[]): number => deliverCommand(a, root, (l) => out.push(l), { home }) as number;
  assert.equal(run(['target', 'add', 'phone', '--kind', 'push', '--hub', 'https://Hub.Example.com/inbox']), 0, out.join('\n'));
  assert.deepEqual((JSON.parse(readFileSync(join(root, '.onecrew', 'delivery.json'), 'utf8')) as Config).targets, [{ name: 'phone', kind: 'push', hub: 'hub.example.com' }]);
  assert.equal(run(['target', 'add', 'bare', '--kind', 'push']), 1, 'a push target without a hub is refused');
  out.length = 0;
  assert.equal(run(['targets']), 0);
  assert.match(out.join('\n'), /phone {2}push {2}your phones on hub\.example\.com/);
  assert.doesNotMatch(out.join('\n'), /not built/);
});

test('a push sends the title and the source to the hub through the person\'s session, and nothing else', () => {
  const calls: { url: string; session: string; body: unknown }[] = [];
  const answer = { status: 200, phones: 1 } as ReturnType<PostSync>;
  const post: PostSync = (url, session, body) => { calls.push({ url, session, body }); return answer; };
  assert.throws(() => sendPushNote(target, msg(), 'x', tmp('none'), post), /sign in to https:\/\/hub\.example\.com first: onecrew hub signin --hub https:\/\/hub\.example\.com/);
  assert.equal(calls.length, 0, 'nothing is sent without a session');
  const home = signedIn();
  sendPushNote(target, msg(), '[high] Checkout test fails (from qa, Inbox I-0001) https://example.test/run/7', home, post);
  assert.deepEqual(calls, [{ url: 'https://hub.example.com/api/push', session: 'sess-1', body: { title: 'Checkout test fails', source: 'qa' } }]);
  assert.deepEqual(pushNote(undefined, '3 messages from OneCrew OS:\n- a\n- b\n- c'), { title: '3 messages from OneCrew OS', source: 'OneCrew OS' }, 'a digest is one notification that says how many');
  for (const [a, why] of [
    [{ status: 401 }, /session on https:\/\/hub\.example\.com ended; sign in again/],
    [{ status: 502, error: 'no phone took the notification' }, /the hub did not notify your phones: no phone took the notification/],
    [{ status: 0, error: 'connect ECONNREFUSED' }, /ECONNREFUSED/],
    [{ status: 200, phones: 0 }, /no phone of yours has notifications on: on the phone, open https:\/\/hub\.example\.com\/inbox\/alerts/],
  ] as const) assert.throws(() => sendPushNote(target, msg(), 'x', home, () => a), why);
});

test('the router hands a push target each single message, so only its title and source go out, and retries a failure', () => {
  const root = tmp('root'); const dir = tmp('dir');
  const got: (Message | undefined)[] = [];
  let fail = true;
  const seams: Seams = { send: (_t, _text, _at, m) => { if (fail) throw new Error('no phone of yours has notifications on'); got.push(m); }, isOpen: () => true };
  const c: Config = { version: 1, targets: [target], rules: [{ target: 'phone' }] };
  deliver(root, dir, msg(), seams, 1000, c);
  assert.equal(readLog(dir).at(-1)!.outcome, 'retry', 'a failure is tried again, not dropped');
  fail = false;
  deliver(root, dir, msg({ key: 'k2' }), seams, 2000, c);
  assert.equal(got.at(-1)?.title, 'Checkout test fails');
});

test('the hub call runs in a child process that reads the session from standard input and returns the hub\'s answer', async (t) => {
  // A stand-in hub in its own process, because the router waits for the answer.
  const server = spawn(process.execPath, ['-e', `require('node:http').createServer((req, res) => { let b = ''; req.on('data', (c) => b += c); req.on('end', () => { const body = JSON.parse(b || 'null'); const ok = req.method === 'POST' && req.url === '/api/push' && req.headers.authorization === 'Bearer sess-9' && req.headers['content-type'] === 'application/json' && JSON.stringify(body) === '{"title":"T","source":"S"}'; res.writeHead(ok ? 200 : 403, { 'content-type': 'application/json' }); res.end(JSON.stringify(ok ? { phones: 2, sent: 2 } : { error: 'refused' })); }); }).listen(0, '127.0.0.1', function () { console.log(this.address().port); });`], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => server.kill());
  const port = await new Promise<string>((ok) => server.stdout.once('data', (d: Buffer) => ok(d.toString().trim())));
  const r = postSync(`http://127.0.0.1:${port}/api/push`, 'sess-9', { title: 'T', source: 'S' });
  assert.deepEqual(r, { status: 200, phones: 2 });
  assert.deepEqual(postSync(`http://127.0.0.1:${port}/api/push`, 'sess-8', { title: 'T', source: 'S' }), { status: 403, error: 'refused' }, 'the stand-in checks the session and the body it was sent');
  const closed = postSync('http://127.0.0.1:9/api/push', 's', {});
  assert.equal(closed.status, 0); assert.ok(closed.error);
});
