/**
 * A real iPhone (issue 399). Maestro drives simulators only, so a phone in someone's hand goes through Appium and its
 * XCUITest driver, which carry out the same commands. Its pictures come from the same session.
 */
import { execFile, spawn } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import type { Device } from '../devices.ts';
import { said } from './mcp.ts';
import type { Command, Fingers } from './mobile.ts';
import type { Phone, PhoneIO } from './phone.ts';

type Fields = Record<string, string | number | Record<string, string | number>>;
const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf';
const freePort = (): Promise<number> => new Promise((ok, no) => { const s = createServer(); s.once('error', no); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as AddressInfo; s.close(() => ok(port)); }); });
/** The commands hold a pattern; an iPhone compares the words themselves. */
const words = (t: unknown): string => String(t).replace(/\\(.)/g, '$1');
const xml = (t: string): string => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');

/** The elements a person can see, from the page source of the XCUITest driver. */
export function elementsOf(source: string): { type: string; label?: string; name?: string; value?: string; at: string }[] {
  return [...source.matchAll(/<XCUIElementType(\w+)\s([^>]*?)\/?>/g)].flatMap(([, type, rest]) => {
    const a = Object.fromEntries([...rest!.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1]!, xml(m[2]!)]));
    if (a.visible !== 'true' || !(a.label || a.name || a.value)) return [];
    return [{ type: type!, ...(a.label ? { label: a.label } : {}), ...(a.name && a.name !== a.label ? { name: a.name } : {}), ...(a.value && a.value !== a.label ? { value: a.value } : {}), at: `${a.x},${a.y} ${a.width}x${a.height}` }];
  });
}

export async function openIphone(device: Device, app: string, file: string | undefined, io: PhoneIO): Promise<Phone> {
  const udid = device.id.replace(/^ios-device:/, ''), port = await freePort(), windows = process.platform === 'win32';
  const drivers = await promisify(execFile)('appium', ['driver', 'list', '--installed', '--json'], { env: io.env, timeout: 60_000 }).then((r) => r.stdout, (e: Error) => { throw new Error(`Appium did not answer: ${e.message.split('\n')[0]}`); });
  if (!/"xcuitest"/.test(drivers)) throw new Error('Appium has no driver for iPhones; install it with appium driver install xcuitest');
  const child = spawn('appium', ['--address', '127.0.0.1', '--port', String(port), '--log-level', 'error'], { env: io.env, stdio: 'ignore', windowsHide: windows });
  let why: string | undefined, session = '';
  child.on('error', (e) => { why = e.message; });
  child.on('exit', (code) => { why ??= `it ended with ${code}`; });
  const ask = async <T,>(method: string, path: string, body?: object, timeoutMs = 120_000): Promise<T> => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, signal: AbortSignal.timeout(timeoutMs), ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) });
    const v = ((await r.json()) as { value: T & { error?: string; message?: string } }).value;
    if (!r.ok) throw new Error((v?.message ?? `Appium answered ${r.status}`).split('\n')[0]!);
    return v;
  };
  const on = <T,>(method: string, path: string, body?: object): Promise<T> => ask<T>(method, `/session/${session}${path}`, body);
  const mobile = (name: string, args: object = {}): Promise<unknown> => on('POST', '/execute/sync', { script: `mobile: ${name}`, args: [args] });
  const close = async (): Promise<void> => { if (session) await on('DELETE', '').catch(() => undefined); child.kill(); };
  try {
    const end = Date.now() + io.timeoutMs;
    for (;;) {
      if (why) throw new Error(`Appium did not start: ${why}`);
      if (await ask('GET', '/status', undefined, 2000).then(() => true, () => false)) break;
      if (Date.now() > end) throw new Error(`Appium did not start in ${io.timeoutMs / 1000} seconds`);
      await new Promise((r) => setTimeout(r, io.everyMs ?? 500));
    }
    io.log(`opening ${app} on ${device.name}`);
    const team = io.env.ONECREW_APPLE_TEAM;
    const s = await ask<{ sessionId: string }>('POST', '/session', { capabilities: { alwaysMatch: { platformName: 'iOS', 'appium:automationName': 'XCUITest', 'appium:udid': udid, 'appium:bundleId': app, 'appium:noReset': true, 'appium:newCommandTimeout': 3600, ...(file ? { 'appium:app': file } : {}), ...(team ? { 'appium:xcodeOrgId': team, 'appium:xcodeSigningId': 'Apple Development' } : {}) }, firstMatch: [{}] } }, 10 * 60_000);
    session = s.sessionId;
  } catch (e) { await close(); throw new Error(`${device.name}: ${(e as Error).message}`); }

  const find = async (f: Fields): Promise<string | undefined> => {
    const t = JSON.stringify(words(f.text ?? f.id)), value = `visible == 1 AND ${f.text === undefined ? `name == ${t}` : `(label ==[c] ${t} OR value ==[c] ${t} OR name ==[c] ${t})`}`;
    return (await on<Record<string, string>[]>('POST', '/elements', { using: '-ios predicate string', value }))[Number(f.index ?? 0)]?.[ELEMENT];
  };
  const must = async (f: Fields): Promise<string> => { for (let i = 0; i < 10; i++) { const e = await find(f); if (e) return e; await new Promise((r) => setTimeout(r, io.everyMs ?? 500)); } throw new Error(`nothing on the screen is ${words(f.text ?? f.id)}`); };
  const typed = async (text: string): Promise<void> => { const e = await on<Record<string, string>>('GET', '/element/active'); await on('POST', `/element/${e[ELEMENT]}/value`, { text }); };
  const place = async (p: unknown): Promise<{ x: number; y: number }> => { const { width, height } = await on<{ width: number; height: number }>('GET', '/window/rect'), [x, y] = String(p).split(',').map((n) => parseInt(n, 10) / 100); return { x: Math.round(x! * width), y: Math.round(y! * height) }; };
  const act = async ([name, v]: Command, secrets: Record<string, string>): Promise<void> => {
    const f = (typeof v === 'object' ? v : {}) as Fields;
    switch (name) {
      case 'tapOn': if (f.point) await mobile('tap', await place(f.point)); else await on('POST', `/element/${await must(f)}/click`, {}); return;
      case 'longPressOn': await mobile('touchAndHold', { elementId: await must(f), duration: 1 }); return;
      case 'doubleTapOn': await mobile('doubleTap', { elementId: await must(f) }); return;
      case 'inputText': return typed(String(v).replace(/\$\{(\w+)\}/g, (_, n: string) => secrets[n] ?? ''));
      case 'eraseText': return typed('\b'.repeat(Number(v)));
      case 'pressKey': if (v === 'Home') await mobile('pressButton', { name: 'home' }); else await typed('\n'); return;
      case 'hideKeyboard': await mobile('hideKeyboard'); return;
      case 'openLink': await mobile('deepLink', { url: v, bundleId: app }); return;
      case 'launchApp': await mobile('terminateApp', { bundleId: app }); await mobile('activateApp', { bundleId: app }); return;
      case 'swipe': {
        if (f.direction) { await mobile('swipe', { direction: String(f.direction).toLowerCase() }); return; }
        const a = await place(f.start), b = await place(f.end);
        await mobile('dragFromToForDuration', { duration: 0.3, fromX: a.x, fromY: a.y, toX: b.x, toY: b.y });
        return;
      }
      case 'scrollUntilVisible': {
        // To see what is further down, the finger moves up.
        const back: Record<string, string> = { DOWN: 'up', UP: 'down', RIGHT: 'left', LEFT: 'right' };
        for (let i = 0; i < 15; i++) { if (await find(f.element as Fields)) return; await mobile('swipe', { direction: back[String(f.direction)] }); }
        throw new Error(`${words((f.element as Fields).text ?? (f.element as Fields).id)} did not come into view`);
      }
      default: throw new Error(`an iPhone cannot do ${name}`);
    }
  };
  return {
    id: udid, name: device.name, platform: 'ios', close,
    open: async (link) => {
      await act(['launchApp'], {});
      if (link) await act(['openLink', link], {});
      return [`${device.name} is a real device, so the app kept the data it had`, 'the log of a real iPhone is not kept, because it holds every app\'s lines'];
    },
    picture: async () => Buffer.from(await on<string>('GET', '/screenshot'), 'base64'),
    fingers: (secrets): Fingers => ({
      act: async (commands) => { try { for (const c of commands) await act(c, secrets); return said('Done.'); } catch (e) { return said((e as Error).message, true); } },
      read: async () => { const all = elementsOf(await on<string>('GET', '/source')); return { said: JSON.stringify({ elements: all }), texts: all.flatMap((e) => [e.label, e.name, e.value].filter((t): t is string => !!t)) }; },
      close: () => undefined,
    }),
  };
}
