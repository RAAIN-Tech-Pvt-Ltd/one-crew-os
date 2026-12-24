// The browser's terminal runs the real deck in a real pseudo terminal: what is typed there is answered by the same engine.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onecrewEntry } from '../src/core/entry.ts';
import { WebHost } from '../src/web/server.ts';
import { WebTerminal } from '../src/web/terminal.ts';
import { makeWorkspace } from './helpers.ts';

test('commands typed in the browser terminal are answered by the real deck', async () => {
  const fx = makeWorkspace();
  const env = { ...process.env, ONECREW_HOME: fx.home };
  const host = new WebHost({ endpoints: {}, terminal: new WebTerminal({ cwd: fx.root, command: process.execPath, args: [onecrewEntry(), 'deck'], env, idleMs: 60_000 }) });
  const started = await host.start();
  const base = `http://127.0.0.1:${started.port}`;
  try {
    const login = await fetch(started.url!, { redirect: 'manual' });
    await login.arrayBuffer();
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const { csrf } = (await (await fetch(`${base}/api/session`, { headers: { cookie } })).json()) as { csrf: string };
    const watching = await fetch(`${base}/api/terminal/stream`, { headers: { cookie } });
    const reader = watching.body!.getReader();
    let seen = '';
    const pump = (async () => { const d = new TextDecoder(); for (;;) { const { value, done } = await reader.read(); if (done) return; seen += d.decode(value); } })().catch(() => undefined);
    const type = (data: string) => fetch(`${base}/api/terminal/input`, { method: 'POST', headers: { 'content-type': 'application/json', cookie, origin: base, 'x-onecrew-csrf': csrf }, body: JSON.stringify({ data }) }).then(async (r) => { await r.arrayBuffer(); return r.status; });
    // Only what arrived after `from` counts, so an answer is never an earlier one; a later redraw does not hide it.
    const until = async (re: RegExp, ms = 30_000, from = 0) => { for (let t = 0; t < ms && !re.test(seen.slice(from)); t += 100) await new Promise((r) => setTimeout(r, 100)); assert.match(seen.slice(from), re); };
    await until(/OneCrew|onecrew/i);
    for (let i = 0; i < 100 && (await type('')) !== 204; i++) await new Promise((r) => setTimeout(r, 100));
    for (const [command, answer] of [['runs', /no agent runs recorded yet/], ['runs show last', /no run last/], ['help', /Type to search/]] as const) {
      const from = seen.length;
      await type(`${command}\r`);
      await until(answer, 30_000, from);
    }
    const before = seen.length;
    await type('tab work\r');
    await type('runs\r');
    await until(/Agent runs: what is running and what state each is in/, 40_000, before);
    await reader.cancel();
    await pump.catch(() => undefined);
  } finally {
    await host.stop();
    await new Promise((r) => setTimeout(r, 500));
    await fx.cleanup();
  }
});
