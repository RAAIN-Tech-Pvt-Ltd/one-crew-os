/**
 * A web page under test: the person's own browser behind the gate, driven through Playwright MCP. The agent
 * gets the tools a person's hands and eyes are, and none that run code in the page or read files.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch } from '../browser.ts';
import type { Case, Check } from './cases.ts';
import type { Driver } from './carry.ts';
import { Film, PageWatch } from './cast.ts';
import { McpClient, said, textOf, type ToolResult } from './mcp.ts';
import type { Ready } from './prepare.ts';

const HANDS = ['browser_snapshot', 'browser_find', 'browser_take_screenshot', 'browser_navigate', 'browser_navigate_back', 'browser_click', 'browser_hover', 'browser_drag', 'browser_type', 'browser_fill_form', 'browser_press_key', 'browser_select_option', 'browser_handle_dialog', 'browser_tabs', 'browser_wait_for', 'browser_resize', 'browser_console_messages', 'browser_network_requests'];
/** For what is drawn; the run lets them through only where that is so. */
const POINTS = ['browser_mouse_move_xy', 'browser_mouse_click_xy', 'browser_mouse_drag_xy', 'browser_mouse_wheel'];
/** They look and change nothing, so a script has no use for them. */
const LOOKS = new Set(['browser_snapshot', 'browser_find', 'browser_take_screenshot', 'browser_console_messages', 'browser_network_requests', 'browser_resize']);
export const SIZE = { width: 1280, height: 800 };

/** How long a script waits for what it needs, in milliseconds. */
const PATIENCE = 8000;
/** What a saved script asserts, without Playwright's test runner. */
const EXPECT = `(what) => {
  const tidy = (t) => t.replace(/\\s+/g, ' ').trim(), fits = (t, w) => (w instanceof RegExp ? w.test(t) : t === w);
  const until = async (look, said) => { for (const end = Date.now() + ${PATIENCE}; ;) { if (await look()) return; if (Date.now() > end) throw new Error(said); await new Promise((r) => setTimeout(r, 200)); } };
  const all = (not) => ({
    toContainText: (w) => until(async () => tidy(await what.innerText()).includes(tidy(w)) !== not, 'the page ' + (not ? 'shows' : 'does not show') + ' "' + w + '"'),
    toBeVisible: () => until(async () => (await what.isVisible()) !== not, 'it is ' + (not ? '' : 'not ') + 'visible'),
    toBeHidden: () => until(async () => (await what.isHidden()) !== not, 'it is ' + (not ? '' : 'not ') + 'hidden'),
    toHaveURL: (w) => until(async () => fits(what.url(), w) !== not, 'the address is ' + what.url()),
    toHaveTitle: (w) => until(async () => fits(await what.title(), w) !== not, 'the title is another'),
  });
  return { ...all(false), not: all(true) };
}`.replace(/\n\s*/g, ' ');

/** A path of the app, or an address one of the allowed origins has. */
export function addressIn(ready: Pick<Ready, 'project' | 'origins'>, to: string): string {
  const url = new URL(to, ready.project.url);
  if (!ready.origins.includes(url.origin)) throw new Error(`${url.origin} is not one of the addresses this test may open (${ready.origins.join(', ')})`);
  return url.href;
}

/** The code Playwright MCP says it ran. */
export const ranCode = (r: ToolResult): string[] => [...textOf(r).matchAll(/### Ran Playwright code\n```js\n([\s\S]*?)\n```/g)].flatMap((m) => m[1]!.split('\n').map((l) => l.trimEnd()).filter((l) => l && !l.trim().startsWith('//')));

/** Takes a test account's values out of every text a run keeps. A trace holds what was typed and sent. */
export function scrub(dir: string, secrets: Record<string, string>): void {
  const swaps = Object.entries(secrets).filter(([, v]) => v.length > 2).flatMap(([name, v]) => [...new Set([v, JSON.stringify(v).slice(1, -1), encodeURIComponent(v), new URLSearchParams({ v }).toString().slice(2)])].map((from) => [Buffer.from(from), Buffer.from(name)] as const));
  if (!swaps.length) return;
  for (const f of readdirSync(dir, { recursive: true }) as string[]) {
    const file = join(dir, f);
    if (!statSync(file).isFile() || /\.(png|jpe?g|mp4|webm)$/i.test(f)) continue;
    const before = readFileSync(file);
    let b = before;
    for (const [from, to] of swaps) for (let i = b.indexOf(from); i >= 0; i = b.indexOf(from, i + to.length)) b = Buffer.concat([b.subarray(0, i), to, b.subarray(i + from.length)]);
    if (b !== before) writeFileSync(file, b);
  }
}

export interface WebOptions { exe: string; mcp: string; ready: Ready; case: Case; runDir: string; headed?: boolean }

export async function openWeb(o: WebOptions): Promise<Driver> {
  const { ready } = o, dir = join(o.runDir, o.case.id), own = mkdtempSync(join(tmpdir(), 'onecrew-qa-'));
  const cleanup: (() => void | Promise<unknown>)[] = [() => rmSync(own, { recursive: true, force: true })];
  const undo = async (): Promise<void> => { for (const f of cleanup.reverse()) { try { await f(); } catch { /* the rest is still let go */ } } };
  try {
    const browser = await launch(o.exe, { args: [...(ready.gate?.args ?? []), `--window-size=${SIZE.width},${SIZE.height}`, '--hide-scrollbars'], ...(o.headed ? { headed: true } : {}) });
    cleanup.push(() => browser.close());
    const film = new Film(o.runDir, o.case.id);
    const watch = await PageWatch.start(browser.ws, film, SIZE);
    const secrets = join(own, 'secrets.env'), init = join(own, 'init.js');
    writeFileSync(secrets, Object.entries(ready.secrets).filter(([k]) => !ready.codes.includes(k)).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join('\n'), { mode: 0o600 });
    // A hidden field is unreadable in the pictures, the video and the live view alike, because the page itself hides it.
    writeFileSync(init, ready.project.mask.length ? `(() => { const s = new CSSStyleSheet(); s.replaceSync(${JSON.stringify(`${ready.project.mask.join(', ')} { filter: blur(14px) !important; }`)}); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; })();` : '');
    const mcp = await McpClient.start(process.execPath, [o.mcp, '--cdp-endpoint', browser.ws, '--caps', 'vision,devtools', '--secrets', secrets, '--init-script', init, '--output-dir', dir, '--viewport-size', `${SIZE.width}x${SIZE.height}`, '--ignore-roots'], { cwd: dir, env: process.env });
    cleanup.push(() => mcp.close());
    // It has read them; nothing needs the file any more.
    rmSync(secrets, { force: true });
    const must = async (name: string, args: Record<string, unknown> = {}): Promise<ToolResult> => { const r = await mcp.call(name, args); if (r.isError) throw new Error(textOf(r).replace(/^### Error\s*/, '').split('\n')[0]!); return r; };
    await must('browser_start_tracing');
    await must('browser_navigate', { url: addressIn(ready, o.case.start) });
    const allowed = new Set([...HANDS, ...POINTS]);
    /** The browser reads its secrets once, and an authenticator's code lasts half a minute, so a code is put in here as it is typed. */
    const typed = new Map<string, string>();
    const withCodes = (v: unknown): unknown => (typeof v === 'string' ? ready.codes.reduce((t, n) => { if (!t.includes(n)) return t; const code = ready.secrets[n]!; typed.set(code, n); return t.split(n).join(code); }, v)
      : Array.isArray(v) ? v.map(withCodes) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withCodes(x)])) : v);
    const named = (r: ToolResult): ToolResult => (typed.size ? { ...r, content: r.content.map((c) => (c.type !== 'text' ? c : { ...c, text: [...typed].reduce((t, [code, n]) => t.split(`'${code}'`).join(`process.env['${n}']`).split(code).join(n), c.text) })) } : r);
    /** The screen's text comes as a file; the agent has no hands for files, so it gets the text. */
    const inlined = (r: ToolResult): ToolResult => ({ ...r, content: r.content.map((c) => (c.type !== 'text' ? c : { ...c, text: c.text.replace(/- \[Snapshot\]\((?:\.\/)?(page-[\w.:-]+\.yml)\)/g, (_, f: string) => { try { const t = readFileSync(join(dir, f), 'utf8'); rmSync(join(dir, f), { force: true }); return `\`\`\`yaml\n${t.length > 20_000 ? `${t.slice(0, 20_000)}\n(cut; use browser_find)` : t.trimEnd()}\n\`\`\``; } catch { return 'Look with browser_snapshot'; } }) })) });

    return {
      tools: (await mcp.tools()).filter((t) => allowed.has(t.name)).map((t) => ({ ...t, inputSchema: { ...t.inputSchema, properties: Object.fromEntries(Object.entries((t.inputSchema.properties ?? {}) as Record<string, unknown>).filter(([k]) => k !== 'filename')) } })),
      call: async (name, { filename: _, ...args }) => {
        if (name === 'browser_navigate' || (name === 'browser_tabs' && args.url)) { try { args.url = addressIn(ready, String(args.url)); } catch (e) { return said((e as Error).message, true); } }
        const r = named(inlined(await mcp.call(name, name === 'browser_type' || name === 'browser_fill_form' ? withCodes(args) as Record<string, unknown> : args)));
        if (name === 'browser_take_screenshot') for (const f of readdirSync(dir).filter((x) => /^page-.*\.(png|jpe?g)$/.test(x))) rmSync(join(dir, f), { force: true });
        return r;
      },
      code: (name, r) => (LOOKS.has(name) ? [] : ranCode(r)),
      play: async (statement) => {
        // The values of the test accounts are known here and in the browser, and never in the script.
        const code = statement.replace(/process\.env(?:\.(\w+)|\[['"](\w+)['"]\])!?/g, (_, a: string, b: string) => JSON.stringify(ready.secrets[a ?? b] ?? '')).replace(/page\.goto\((['"])\/(?!\/)/g, (_, quote: string) => `page.goto(${quote}${new URL(ready.project.url!).origin}/`);
        await must('browser_run_code_unsafe', { code: `async (page) => { page.setDefaultTimeout(${PATIENCE}); const expect = ${EXPECT}; ${code}\n}` });
      },
      proof: (words, gone) => `await expect(page.locator('body'))${gone ? '.not' : ''}.toContainText(${JSON.stringify(words)}, { useInnerText: true });`,
      capture: async (base) => {
        const name = base.slice(dir.length + 1);
        await must('browser_take_screenshot', { filename: `${name}.png` });
        await must('browser_snapshot', { filename: `${name}.yml` });
        return readFileSync(`${base}.yml`, 'utf8');
      },
      check: (c) => checkPage(watch, c),
      refused: () => ready.gate?.refused.slice() ?? [],
      close: async () => {
        const notes: string[] = [];
        const last = async (name: string, args: Record<string, unknown> = {}): Promise<void> => { try { await must(name, args); } catch (e) { notes.push(`${name.replace('browser_', '').replace(/_/g, ' ')} was not kept: ${(e as Error).message}`); } };
        await last('browser_console_messages', { level: 'debug', all: true, filename: 'console.log' });
        await last('browser_network_requests', { static: true, all: true, filename: 'network.log' });
        await last('browser_stop_tracing');
        const novideo = await watch.end(join(dir, 'video.mp4'));
        if (novideo) notes.push(novideo);
        await undo();
        for (const f of readdirSync(dir).filter((x) => x.startsWith('page-'))) rmSync(join(dir, f), { force: true });
        scrub(dir, ready.secrets);
        for (const [code, n] of typed) scrub(dir, { [n]: code });
        return notes;
      },
    };
  } catch (e) { await undo(); throw e; }
}

const flat = (t: string): string => t.replace(/\s+/g, ' ').trim();
/** A check is asked again for a few seconds, because a page may still be drawing. That something is gone has to hold too. */
async function checkPage(page: PageWatch, c: Check): Promise<{ met: boolean; saw: string }> {
  const look = async (): Promise<{ met: boolean; saw: string }> => {
    if (c.kind === 'url') { const at = await page.evaluate<string>('location.pathname + location.search + location.hash'); return { met: at.endsWith(c.value) || at.split(/[?#]/)[0]!.endsWith(c.value), saw: `the address is ${at}` }; }
    if (c.kind === 'title') { const t = flat(await page.evaluate<string>('document.title')); return { met: t === flat(c.value), saw: `the title is "${t}"` }; }
    const has = flat(await page.evaluate<string>('document.body ? document.body.innerText : ""')).includes(flat(c.value));
    return c.kind === 'text' ? { met: has, saw: has ? 'the page shows it' : 'the page does not show it' } : { met: !has, saw: has ? 'the page shows it' : 'the page does not show it' };
  };
  for (const until = Date.now() + 5000; ;) {
    const r = await look();
    if (r.met || Date.now() > until) return r;
    await new Promise((ok) => setTimeout(ok, 200));
  }
}
