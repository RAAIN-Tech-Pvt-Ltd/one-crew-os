#!/usr/bin/env node
/**
 * Pictures of every page of the web app in a real browser, and the checks a person would otherwise do by eye.
 *
 * It builds nothing: run `npm run web:build` first. It makes the `busy` fixture workspace (the same one the terminal
 * pictures use), starts `onecrew ui start` on it (which, unlike `deck --web`, leaves the one-time link for it to use), signs in with the link it prints, and opens each page in headless
 * Chrome or Edge (the one `findBrowser` finds, or ONECREW_BROWSER) at a laptop and a phone size, in the light and the
 * dark theme. Each picture is a PNG; index.html shows them all. A page fails when the browser logs an error or an
 * uncaught exception, when it shows "could not be read", when controls lie over each other, or when it shows nothing.
 *
 *   node scripts/test/web-shots.mjs [--out build/web-shots] [--only inbox,people] [--sizes laptop,phone] [--themes light,dark]
 *
 * Exit 0 when every page passes, 1 when any fails, 2 when the app is not built or no browser is installed.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { QaRuns } from '../../src/core/qa/runs.ts';
import { fixture } from './ui-shots.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PAGES = ['inbox', 'people', 'pipeline', 'server', 'decisions', 'briefings', 'roles', 'runs', 'posts', 'projects', 'work', 'jobs', 'agent-runs', 'agents', 'models', 'git', 'pulls', 'quality', 'qa', 'connections', 'setup', 'settings', 'access', 'documents'];
/** Views of a page that look nothing like the page itself, by the name of their pictures. */
export const VIEWS = ['qa-pulls', 'qa-run', 'qa-findings', 'qa-drafts', 'jobs-templates'];
export const SIZES = { laptop: [1440, 900], phone: [390, 844] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The words on a page that mean it did not work, whatever the browser logged. */
export function pageProblems({ text, errors, over = 0, covered = [] }) {
  const found = [...errors.map((e) => `browser error: ${e}`)];
  if (/could not be read/i.test(text)) found.push('the page says it could not be read');
  if (/\bundefined\b|\bNaN\b|\[object Object\]/.test(text)) found.push('a value leaked from code (undefined, NaN or [object Object])');
  if (over > 0) found.push(`the window scrolls as well as the page, by ${over} pixels`);
  for (const c of covered) found.push(c);
  if (text.trim().length < 40) found.push('the page is empty');
  return found;
}

/** Runs in the page: controls that lie over each other, a chosen tab that is outside the window, and a row meant to scroll sideways that also scrolls down. */
export function coveredControls() {
  const name = (e) => (e.getAttribute('aria-label') || e.innerText || e.tagName).trim().split('\n')[0].slice(0, 40);
  const seen = [...document.querySelectorAll('main button, main a[href], main input, main select, main textarea')].map((e) => ({ e, r: e.getBoundingClientRect() })).filter(({ r }) => r.width > 2 && r.height > 2);
  const found = [];
  for (const [i, a] of seen.entries()) for (const b of seen.slice(i + 1)) {
    if (a.e.contains(b.e) || b.e.contains(a.e)) continue;
    const wide = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), high = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
    if (wide > 3 && high > 3) found.push(`"${name(a.e)}" and "${name(b.e)}" lie over each other`);
  }
  for (const e of document.querySelectorAll('nav [aria-current="page"]')) {
    const r = e.getBoundingClientRect();
    if (r.width && r.left >= 0 && r.right > innerWidth + 3) found.push(`the chosen tab "${name(e)}" is cut off`);
  }
  for (const e of document.querySelectorAll('.overflow-x-auto')) if (e.clientHeight && e.scrollHeight > e.clientHeight && getComputedStyle(e).overflowY !== 'hidden') found.push(`"${name(e)}" also scrolls up and down`);
  return found.slice(0, 5);
}

/** A small Chrome DevTools Protocol client: commands by name, and the events the page sends. */
export async function browserSession(browser) {
  const profile = mkdtempSync(join(tmpdir(), 'onecrew-shots-'));
  const child = spawn(browser, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars', '--force-color-profile=srgb', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), 'about:blank'], { stdio: 'ignore' });
  const portFile = join(profile, 'DevToolsActivePort');
  for (const until = Date.now() + 30_000; !existsSync(portFile);) { if (Date.now() > until) throw new Error('the browser did not start'); await sleep(100); }
  await sleep(200);
  const port = readFileSync(portFile, 'utf8').split('\n')[0];
  const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((p) => p.type === 'page');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => { socket.addEventListener('open', ok); socket.addEventListener('error', no); });
  let next = 1;
  const waiting = new Map();
  const listeners = [];
  socket.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id !== undefined) { waiting.get(m.id)?.(m); waiting.delete(m.id); } else for (const l of listeners) l(m);
  });
  // A browser that is closing may end before it answers; what still waits is told so.
  socket.addEventListener('close', () => { for (const answer of waiting.values()) answer({ error: { message: 'the browser has closed' } }); waiting.clear(); });
  const send = (method, params = {}) => new Promise((ok, no) => {
    const id = next++;
    waiting.set(id, (m) => (m.error ? no(new Error(m.error.message)) : ok(m.result)));
    socket.send(JSON.stringify({ id, method, params }));
  });
  return {
    send, on: (l) => listeners.push(l),
    close: async () => { try { await send('Browser.close'); } catch { /* gone */ } socket.close(); child.kill(); await sleep(300);
      // The browser lets go of its profile a little after it ends; a folder left behind must not hide what went wrong before.
      try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { console.error(`The browser's temporary folder was left at ${profile}: ${e.code}`); } },
  };
}

/** Starts the web interface on the workspace and answers the sign-in link it prints. */
async function startWeb(ws) {
  const child = spawn(process.execPath, [join(ROOT, 'bin', 'onecrew.js'), 'ui', 'start'], { cwd: ws.root, env: { ...process.env, ONECREW_HOME: ws.home }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  for (const until = Date.now() + 30_000; ;) {
    const m = /http:\/\/127\.0\.0\.1:\d+\/login\?token=[\w-]+/.exec(out);
    if (m) return { login: m[0], stop: () => child.kill() };
    if (Date.now() > until || child.exitCode !== null) throw new Error('the web interface did not start: ' + out.trim().slice(-300));
    await sleep(200);
  }
}

/** The page started the workspace's background service; left running it holds the folder open on Windows. */
const endService = (ws) => spawnSync(process.execPath, [join(ROOT, 'bin', 'onecrew.js'), 'daemon', 'stop'], { cwd: ws.root, env: { ...process.env, ONECREW_HOME: ws.home }, stdio: 'ignore' });

async function main(argv) {
  const opt = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
  if (!existsSync(join(ROOT, 'build', 'web-app', 'index.html'))) { console.error('The web app is not built. Run: npm run web:build'); return 2; }
  const { findBrowser } = await import('../../src/core/browser.ts');
  const browser = findBrowser();
  if (!browser) { console.error('No Chrome or Edge found. Install one, or set ONECREW_BROWSER to its program.'); return 2; }
  const out = resolve(opt('--out', join(ROOT, 'build', 'web-shots')));
  const only = opt('--only', '')?.split(',').filter(Boolean);
  const sizes = opt('--sizes', 'laptop,phone').split(',');
  const themes = opt('--themes', 'light,dark').split(',');
  mkdirSync(out, { recursive: true });
  const base = mkdtempSync(join(tmpdir(), 'onecrew-web-shots-'));
  const ws = fixture('busy', base), web = await startWeb(ws);
  const b = await browserSession(browser);
  const results = [];
  try {
    let errors = [];
    b.on((m) => {
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description?.split('\n')[0] ?? m.params.exceptionDetails.text);
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(m.params.entry.text);
    });
    await b.send('Page.enable'); await b.send('Runtime.enable'); await b.send('Log.enable');
    await b.send('Page.navigate', { url: web.login });
    await sleep(1500);
    const origin = new URL(web.login).origin;
    const paths = { 'qa-pulls': 'qa?view=pulls', 'qa-run': `qa?run=${new QaRuns(ws.root, ws.home).list()[0]?.id}`, 'qa-findings': 'qa?view=findings', 'qa-drafts': 'qa?view=drafts', 'jobs-templates': 'jobs?tab=templates' };
    for (const page of [...PAGES, ...VIEWS].filter((p) => !only?.length || only.includes(p))) {
      for (const size of sizes) {
        const [width, height] = SIZES[size];
        await b.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: size === 'phone' });
        for (const theme of themes) {
          errors = [];
          await b.send('Runtime.evaluate', { expression: `localStorage.setItem('onecrew.theme', ${JSON.stringify(theme)}); localStorage.setItem('onecrew.terminal', 'closed')` });
          await b.send('Page.navigate', { url: `${origin}/app/${paths[page] ?? page}` });
          for (const until = Date.now() + 10_000; Date.now() < until;) {
            await sleep(400);
            const busy = (await b.send('Runtime.evaluate', { expression: `document.querySelectorAll('[aria-busy="true"]').length`, returnByValue: true })).result.value;
            if (!busy) break;
          }
          await sleep(600);
          const text = (await b.send('Runtime.evaluate', { expression: `document.querySelector('main')?.innerText ?? ''`, returnByValue: true })).result.value;
          const over = (await b.send('Runtime.evaluate', { expression: 'document.documentElement.scrollHeight - document.documentElement.clientHeight', returnByValue: true })).result.value;
          const covered = (await b.send('Runtime.evaluate', { expression: `(${coveredControls})()`, returnByValue: true })).result.value;
          const shot = await b.send('Page.captureScreenshot', { format: 'png' });
          const name = `${page}-${size}-${theme}.png`;
          writeFileSync(join(out, name), Buffer.from(shot.data, 'base64'));
          const problems = pageProblems({ text, errors, over, covered });
          results.push({ page, size, theme, name, problems });
          console.log(`${problems.length ? 'fail' : 'pass'}  ${name}${problems.length ? '  ' + problems.join('; ') : ''}`);
        }
      }
    }
  } finally { await b.close(); web.stop(); endService(ws);
    // Windows may hold the folder a little longer than the service lives; the pictures are what was asked for.
    try { rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { console.error(`The temporary workspace is still in use and was left at ${base}: ${e.code}`); }
  }
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  writeFileSync(join(out, 'index.html'), `<!doctype html><meta charset="utf-8"><title>Web app pictures</title><style>body{font:14px system-ui;margin:24px;background:#f6f7f9}figure{display:inline-block;margin:0 16px 24px 0;vertical-align:top}img{max-width:720px;border:1px solid #ddd;border-radius:8px}figcaption{margin-top:6px}.fail{color:#b42318}</style>
${results.map((r) => `<figure><img src="${r.name}" alt="${esc(r.page)}, ${r.size}, ${r.theme}"><figcaption class="${r.problems.length ? 'fail' : ''}">${esc(r.name)}${r.problems.length ? ': ' + esc(r.problems.join('; ')) : ''}</figcaption></figure>`).join('\n')}`);
  const failed = results.filter((r) => r.problems.length).length;
  console.log(`${results.length - failed} of ${results.length} pictures pass. Open ${join(out, 'index.html')}`);
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
