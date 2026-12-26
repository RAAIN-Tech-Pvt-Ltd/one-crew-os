/**
 * The screen of a run as it happens (issues 396 and 397). The browser sends a picture whenever it changes; the newest one
 * is one file that a viewer reads, and all of them become the run's video at the end.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { Cdp } from '../browser.ts';

/** The newest picture of a case that is running. */
export const liveFile = (runDir: string, caseId: string): string => join(runDir, 'live', `${caseId}.jpg`);
/** At most this many pictures a second. */
export const FPS = 10;
const MAX_FRAMES = 20_000;

/** Takes pictures as they come, from a browser or a device, and turns them into a video. A phone's own recorder is in stream.ts. */
export class Film {
  private frames: { file: string; at: number }[] = [];
  private live: string;
  private dir: string;
  constructor(runDir: string, caseId: string) {
    this.live = liveFile(runDir, caseId);
    this.dir = join(runDir, 'live', `${caseId}.frames`);
    mkdirSync(dirname(this.live), { recursive: true, mode: 0o700 });
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }
  add(jpeg: Buffer, at = Date.now()): void {
    const last = this.frames.at(-1);
    if (last && at - last.at < 1000 / FPS) return;
    if (this.frames.length < MAX_FRAMES) { const file = join(this.dir, `${this.frames.length}.jpg`); writeFileSync(file, jpeg); this.frames.push({ file, at }); }
    writeFileSync(`${this.live}.new`, jpeg);
    renameSync(`${this.live}.new`, this.live);
  }
  /** Ends it without a video, because there is a better one. */
  drop(): undefined { rmSync(this.live, { force: true }); rmSync(this.dir, { recursive: true, force: true }); }
  /** The video, or why there is none. The newest picture goes, so a viewer knows it is over. */
  async end(to: string): Promise<string | undefined> {
    rmSync(this.live, { force: true });
    try {
      if (!this.frames.length) return 'no video: the screen was never shown';
      const list = this.frames.map((f, i) => `file '${f.file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'\nduration ${(Math.max(50, (this.frames[i + 1]?.at ?? f.at + 1000) - f.at) / 1000).toFixed(3)}`);
      // The last picture is named twice, or ffmpeg leaves its time out.
      writeFileSync(join(this.dir, 'list.txt'), `ffconcat version 1.0\n${list.join('\n')}\n${list.at(-1)!.split('\n')[0]}\n`);
      await promisify(execFile)('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'concat', '-safe', '0', '-i', join(this.dir, 'list.txt'), '-vf', "scale='trunc(iw/2)*2':'trunc(ih/2)*2'", '-fps_mode', 'vfr', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', to], { timeout: 5 * 60_000, windowsHide: true });
      return undefined;
    } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'no video: ffmpeg is not installed' : `no video: ${(e as Error).message.split('\n').at(-1)}`; }
    finally { rmSync(this.dir, { recursive: true, force: true }); }
  }
}

/** Watches every page a browser opens, and asks the one a person would see. */
export class PageWatch {
  private cdp: Cdp;
  private film: Film;
  private pages = new Map<string, string>();
  private current: string | undefined;
  private constructor(cdp: Cdp, film: Film) { this.cdp = cdp; this.film = film; }

  static async start(ws: string, film: Film, size: { width: number; height: number }): Promise<PageWatch> {
    const cdp = await Cdp.open(ws, false), w = new PageWatch(cdp, film);
    const attach = async (targetId: string): Promise<void> => {
      if (w.pages.has(targetId)) return;
      w.pages.set(targetId, '');
      const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
      w.pages.set(targetId, sessionId);
      w.current = sessionId;
      await cdp.send('Page.enable', {}, sessionId);
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: size.width, maxHeight: size.height }, sessionId);
    };
    cdp.on((m) => {
      if (m.method === 'Page.screencastFrame') {
        const p = m.params as { data: string; sessionId: number };
        w.current = m.sessionId;
        // The browser sends the next one only once this one is acknowledged.
        cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }, m.sessionId).catch(() => undefined);
        try { film.add(Buffer.from(p.data, 'base64')); } catch { /* a full disk ends the film, not the run */ }
      } else if (m.method === 'Target.targetCreated') {
        const t = (m.params as { targetInfo: { type: string; targetId: string } }).targetInfo;
        if (t.type === 'page') attach(t.targetId).catch(() => undefined);
      } else if (m.method === 'Target.targetDestroyed') {
        const gone = w.pages.get((m.params as { targetId: string }).targetId);
        w.pages.delete((m.params as { targetId: string }).targetId);
        if (w.current === gone) w.current = [...w.pages.values()].at(-1);
      }
    });
    const { targetInfos } = (await cdp.send('Target.getTargets')) as { targetInfos: { type: string; targetId: string }[] };
    for (const t of targetInfos.filter((x) => x.type === 'page')) await attach(t.targetId);
    await cdp.send('Target.setDiscoverTargets', { discover: true });
    return w;
  }
  async evaluate<T>(expression: string): Promise<T> {
    const r = (await this.cdp.send('Runtime.evaluate', { expression, returnByValue: true }, this.current)) as { result: { value: T } };
    return r.result.value;
  }
  async end(to: string): Promise<string | undefined> { this.cdp.close(); return this.film.end(to); }
}
