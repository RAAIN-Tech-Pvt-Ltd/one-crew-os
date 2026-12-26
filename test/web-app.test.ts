// The web application (src/web/app): served at /app when it is built, the older pages and the main page sending the
// person to it, and the terminal page moving to /terminal. Without it, or without the option, nothing changes.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { appFile, WebHost, type WebHostOptions } from '../src/web/server.ts';
import { PLACES } from '../src/core/places.ts';
import { pageProblems, PAGES as SHOT_PAGES } from '../scripts/test/web-shots.mjs';

// The runner forces the exit; on Windows libuv aborts if a fetched socket is still closing then.
after(() => new Promise((r) => setTimeout(r, 250)));

function built(): string {
  const dir = mkdtempSync(join(tmpdir(), 'crew-web-app-')) + '/';
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html>\n<html lang="en">\n<head><script type="module" src="/app/assets/index-1.js"></script></head><body><div id="root"></div></body></html>');
  writeFileSync(join(dir, 'assets', 'index-1.js'), 'console.log(1)');
  return dir;
}

async function signedIn(o: Partial<WebHostOptions>) {
  const host = new WebHost({ endpoints: {}, ...o });
  const started = await host.start();
  const base = `http://127.0.0.1:${started.port}`;
  const login = await fetch(`${base}/login?token=${started.url!.split('token=')[1]}`, { redirect: 'manual' });
  await login.arrayBuffer();
  const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const get = (path: string, signed = true) => fetch(base + path, { redirect: 'manual', headers: signed ? { cookie } : {} });
  return { get, stop: () => host.stop() };
}

test('a file of the built app is served, and any other address under /app gets the app page', () => {
  const dir = built();
  assert.deepEqual(appFile('/app/assets/index-1.js', [dir]), { file: join(dir, 'assets', 'index-1.js'), index: false });
  assert.deepEqual(appFile('/app/people', [dir]), { file: join(dir, 'index.html'), index: true });
  assert.deepEqual(appFile('/app/../../etc/passwd', [dir]), { file: join(dir, 'index.html'), index: true }, 'a path out of the folder gets the app page, never the file');
  assert.equal(appFile('/app/', ['/nowhere/']), 'not-built');
});

test('with the app built, the main page and the older pages lead to it, and the terminal page moves to /terminal', async () => {
  const s = await signedIn({ app: true, appDirs: [built()] });
  try {
    const home = await s.get('/');
    assert.equal(home.status, 302);
    assert.equal(home.headers.get('location'), '/app/inbox');
    const people = await s.get('/people?x=1');
    assert.equal(people.headers.get('location'), '/app/people?x=1');
    const page = await s.get('/app/people');
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<html lang="en" data-terminal="0">/, 'the page says whether this server runs a terminal');
    assert.match(page.headers.get('content-security-policy')!, /default-src 'self'/);
    assert.match(page.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
    const js = await s.get('/app/assets/index-1.js');
    assert.equal(js.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.match(js.headers.get('cache-control')!, /immutable/);
    assert.equal((await s.get('/app/people', false)).status, 401, 'the app needs the session like every page');
    assert.equal((await s.get('/', false)).status, 401);
  } finally { await s.stop(); }
});

test('without the option, or with the app not built, the pages are served as before', async () => {
  for (const o of [{ appDirs: [built()] }, { app: true, appDirs: ['/nowhere/'] }]) {
    const s = await signedIn(o);
    try {
      assert.equal((await s.get('/people')).status, 200);
      const app = await s.get('/app/people');
      assert.equal(app.status, o.app ? 503 : 404);
    } finally { await s.stop(); }
  }
});

test('the picture tool covers every page and reports what a person would see as broken', () => {
  assert.deepEqual([...SHOT_PAGES].sort(), PLACES.flatMap((p) => p.parts.flatMap((x) => (x.path ? [x.path.slice(1)] : []))).sort());
  assert.deepEqual(pageProblems({ text: 'Inbox. What your assistants found that needs you, most urgent first. Nothing needs you right now.', errors: [] }), []);
  assert.deepEqual(pageProblems({ text: 'This page could not be read.', errors: ['TypeError: x is undefined'] }), ['browser error: TypeError: x is undefined', 'the page says it could not be read', 'the page is empty']);
  assert.deepEqual(pageProblems({ text: 'Inbox. What your assistants found that needs you, most urgent first.', errors: [], covered: ['"A" and "B" lie over each other'] }), ['"A" and "B" lie over each other']);
  assert.match(pageProblems({ text: 'Spent $NaN this month on the CEO assistant and the CTO assistant.', errors: [] })[0]!, /leaked/);
});
