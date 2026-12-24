/**
 * The browser the person already has, driven through the Chrome DevTools Protocol: found, started with a throwaway profile
 * and closed without leaving anything behind.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CANDIDATES: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
  linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge', '/opt/pw-browsers/chromium'],
};
const onWindows = (env: NodeJS.ProcessEnv): string[] => [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter((d): d is string => !!d).flatMap((d) => [join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'), join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe')]);

/** The browser to use: $ONECREW_BROWSER, then the usual install locations. Null when none is found. */
export function findBrowser(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists: (p: string) => boolean = existsSync): string | null {
  if (env.ONECREW_BROWSER) return exists(env.ONECREW_BROWSER) ? env.ONECREW_BROWSER : null;
  return (platform === 'win32' ? onWindows(env) : CANDIDATES[platform] ?? CANDIDATES.linux!).find(exists) ?? null;
}

export type Msg = { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message: string }; sessionId?: string };

/** How long one question to the browser may take. */
const ANSWER_MS = 30_000;

export class Cdp {
  private ws: WebSocket;
  private next = 1;
  private waiting = new Map<number, (m: Msg) => void>();
  /** What the browser reported, for a reader that looks at it all at the end. */
  readonly events: Msg[] = [];
  private listeners: ((m: Msg) => void)[] = [];
  /** `keep` is off for a long session, whose events would fill the memory. */
  constructor(ws: WebSocket, keep = true) {
    this.ws = ws;
    // A browser that has gone answers nothing: whatever is waiting is told so.
    ws.addEventListener('close', () => { for (const [id, take] of [...this.waiting]) take({ id, error: { message: 'the browser closed the connection' } }); });
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(String(e.data)) as Msg;
      if (m.id !== undefined) this.waiting.get(m.id)?.(m);
      else { if (keep) this.events.push(m); this.listeners.forEach((l) => l(m)); }
    });
  }
  static open(url: string, keep = true): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const timer = setTimeout(() => { ws.close(); reject(new Error('the browser did not accept the connection in time')); }, ANSWER_MS);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(new Cdp(ws, keep)); });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('could not connect to the browser')); });
    });
  }
  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = ANSWER_MS): Promise<Record<string, unknown>> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error(`${method}: the browser did not answer in ${timeoutMs / 1000} seconds`)); }, timeoutMs);
      this.waiting.set(id, (m) => { clearTimeout(timer); this.waiting.delete(id); m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result ?? {}); });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  on(listen: (m: Msg) => void): void { this.listeners.push(listen); }
  once(method: string, timeoutMs: number): Promise<Msg | null> {
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(null), timeoutMs);
      const l = (m: Msg) => { if (m.method === method) { clearTimeout(t); this.listeners = this.listeners.filter((x) => x !== l); resolve(m); } };
      this.listeners.push(l);
    });
  }
  close(): void { this.ws.close(); }
}

export interface Browser { child: ChildProcess; /** Where it takes commands. */ ws: string; /** Ends it and removes its profile. */ close: () => Promise<void> }

/** Starts it with a profile of its own. `headed` shows its window. */
export function launch(exe: string, o: { args?: string[]; headed?: boolean } = {}): Promise<Browser> {
  const profile = mkdtempSync(join(tmpdir(), 'onecrew-browser-'));
  // Chrome's own sandbox cannot start as the root user, which is what most containers run as.
  const root = process.platform === 'linux' && process.getuid?.() === 0;
  const child = spawn(exe, [...(o.headed ? [] : ['--headless=new', '--disable-gpu']), ...(root ? ['--no-sandbox'] : []), '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', ...(o.args ?? []), 'about:blank'], { windowsHide: !o.headed, stdio: ['ignore', 'ignore', 'pipe'] });
  const close = async (): Promise<void> => {
    // The browser holds its profile until its whole process tree has gone; on Windows that takes more than a kill.
    const gone = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise<void>((done) => { child.once('exit', () => done()); setTimeout(done, 5000).unref(); });
    if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else child.kill();
    await gone;
    // A profile that cannot be removed is said, and does not discard work that succeeded.
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }); } catch (err) { process.stderr.write(`the browser's temporary profile was left at ${profile}: ${(err as Error).message}\n`); }
  };
  return new Promise((resolve, reject) => {
    const fail = (why: string): void => { clearTimeout(timer); void close().then(() => reject(new Error(why))); };
    let buf = '', up = false;
    const timer = setTimeout(() => fail('the browser did not start in time'), 20_000);
    child.stderr!.on('data', (d: Buffer) => {
      if (up) return;
      buf += d.toString();
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) { up = true; clearTimeout(timer); resolve({ child, ws: m[1]!, close }); }
    });
    child.on('error', (e) => { if (!up) fail(e.message); });
    child.on('exit', (code) => {
      if (up) return;
      // On Windows, Edge can hand over to a second process and end the first with 0; that one says where it listens in a file.
      if (process.platform !== 'win32' || code !== 0) return fail('the browser exited before it was ready');
      const look = setInterval(() => {
        const [port, path] = existsSync(join(profile, 'DevToolsActivePort')) ? readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n') : [];
        if (!port || !path) return;
        clearInterval(look); clearTimeout(timer); up = true;
        const ws = `ws://127.0.0.1:${port}${path.trim()}`;
        // Ending the first process ends nothing, so the browser is asked to close itself.
        resolve({ child, ws, close: async () => { try { const c = await Cdp.open(ws, false); await c.send('Browser.close').catch(() => undefined); c.close(); } catch { /* it is gone */ } await close(); } });
      }, 100);
      look.unref();
    });
  });
}
