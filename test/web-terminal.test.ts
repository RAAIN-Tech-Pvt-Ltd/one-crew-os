// The browser terminal is full shell access, so nothing reaches it without the session, the origin and the CSRF token.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ShellDeps } from '../src/core/shell/pty.ts';
import { WebHost } from '../src/web/server.ts';
import { browserEnv, WebTerminal } from '../src/web/terminal.ts';

test('the terminal takes input only from the signed-in page, and its output reaches it', async () => {
  const typed: string[] = [];
  let say: (d: string) => void = () => undefined;
  let killed = false;
  const deps = { spawn: () => ({ onData: (f: (d: string) => void) => { say = f; }, onExit: () => undefined, write: (d: string) => typed.push(d), resize: () => undefined, kill: () => { killed = true; } }) } as unknown as ShellDeps;
  const host = new WebHost({ endpoints: {}, terminal: new WebTerminal({ cwd: '.', command: 'x', args: [], load: async () => deps }) });
  const started = await host.start();
  const base = `http://127.0.0.1:${started.port}`;
  try {
    const post = (headers: Record<string, string>) => fetch(`${base}/api/terminal/input`, { method: 'POST', headers, body: JSON.stringify({ data: 'ls\r' }) }).then(async (r) => { await r.arrayBuffer(); return r.status; });
    const stream = () => fetch(`${base}/api/terminal/stream`);
    const refused = await stream();
    await refused.arrayBuffer();
    assert.equal(refused.status, 401);

    const login = await fetch(started.url!, { redirect: 'manual' });
    await login.arrayBuffer();
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const { csrf } = (await (await fetch(`${base}/api/session`, { headers: { cookie } })).json()) as { csrf: string };
    const json = { 'content-type': 'application/json' };
    assert.equal(await post({ ...json, origin: base, 'x-onecrew-csrf': csrf }), 401, 'no cookie');
    assert.equal(await post({ ...json, cookie, 'x-onecrew-csrf': csrf }), 403, 'no origin');
    assert.equal(await post({ ...json, cookie, origin: 'http://evil.test', 'x-onecrew-csrf': csrf }), 403);
    assert.equal(await post({ ...json, cookie, origin: base, 'x-onecrew-csrf': 'wrong' }), 403);
    assert.deepEqual(typed, []);

    const watching = await fetch(`${base}/api/terminal/stream`, { headers: { cookie } });
    const reader = watching.body!.getReader();
    // The input is accepted once the program has started.
    let status = 0;
    for (let i = 0; i < 100 && status !== 204; i++) status = await post({ ...json, cookie, origin: base, 'x-onecrew-csrf': csrf });
    assert.equal(status, 204);
    assert.deepEqual(typed, ['ls\r']);
    say('hello');
    assert.match(new TextDecoder().decode((await reader.read()).value), /event: output\ndata: "hello"/);
    await reader.cancel();
  } finally {
    await host.stop();
  }
  assert.ok(killed, 'stopping the web ends the program');
});

test('the browser terminal is described as what it is, whatever started the service', () => {
  const env = browserEnv({ ONECREW_GRAPHICS: '1:10x20', ONECREW_LOGO: 'image', NO_COLOR: '1', PATH: 'p' });
  assert.equal(env.ONECREW_GRAPHICS, 'p:9x18');
  assert.equal(env.ONECREW_LOGO, undefined);
  assert.equal(env.NO_COLOR, undefined);
  assert.equal(env.PATH, 'p');
});

test('a reloaded page gets the terminal modes and the screen since its last clear, and the program ends when no page is open', async () => {
  let say: (d: string) => void = () => undefined;
  const typed: string[] = [];
  let killed = 0;
  let spawned = 0;
  const deps = { spawn: () => (spawned++, { onData: (f: (d: string) => void) => { say = f; }, onExit: () => undefined, write: (d: string) => typed.push(d), resize: () => undefined, kill: () => { killed++; } }) } as unknown as ShellDeps;
  const term = new WebTerminal({ cwd: '.', command: 'x', args: [], load: async () => deps, idleMs: 50 });
  const page = () => {
    const sent: string[] = [];
    let close: () => void = () => undefined;
    const res = { writeHead: () => undefined, flushHeaders: () => undefined, write: (t: string) => { sent.push(t); return true; }, end: () => undefined, on: (e: string, f: () => void) => { if (e === 'close') close = f; } };
    return { res: res as never, sent, close: () => close() };
  };
  const first = page();
  await term.watch('s', first.res);
  // The deck's start: alternate screen, no wrapping, a theme colour; then a frame, a clear, and the frame after it.
  say('\u001b[?1049h\u001b[?7l\u001b]11;#0c0c0c\u0007\u001b[?1000;1006h');
  say('old frame\u001b[2');
  say('Jlogo row\u001b[1;1H');
  say('the bar');
  const again = page();
  await term.watch('s', again.res);
  const replay = JSON.parse(again.sent.join('').split('data: ')[1]!.split('\n')[0]!) as string;
  for (const mode of ['\u001b[?1049h', '\u001b[?7l', '\u001b]11;#0c0c0c\u0007', '\u001b[?1000h', '\u001b[?1006h']) assert.ok(replay.includes(mode), JSON.stringify(mode));
  assert.match(replay, /\u001b\[2Jlogo row\u001b\[1;1Hthe bar$/, 'the screen from its last clear, even one split between two outputs');
  assert.doesNotMatch(replay, /old frame/);
  first.close();
  again.close();
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(killed, 1, 'no page open: the program ended');
  const back = page();
  await term.watch('s', back.res);
  assert.equal(spawned, 2, 'opening the page starts it again');
  back.close();
  await term.stop();
});

test('the web terminal listens on 127.0.0.1 only, so no network address reaches it (ADR 0013)', async (t) => {
  const { networkInterfaces } = await import('node:os');
  const { connect } = await import('node:net');
  const lan = Object.values(networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address;
  if (!lan) { t.skip('this machine has no network address to try'); return; }
  const host = new WebHost({ endpoints: {}, terminal: new WebTerminal({ cwd: '.', command: 'x', args: [], load: async () => ({}) as ShellDeps }) });
  const started = await host.start();
  try {
    const reached = await new Promise<boolean>((done) => {
      const s = connect({ host: lan, port: started.port! }, () => { s.destroy(); done(true); });
      s.on('error', () => done(false)); s.setTimeout(2000, () => { s.destroy(); done(false); });
    });
    assert.equal(reached, false, `${lan}:${started.port} must not answer`);
    assert.match(started.url!, /^http:\/\/127\.0\.0\.1:/);
  } finally { await host.stop(); }
});
