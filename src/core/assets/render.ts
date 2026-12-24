/**
 * PNG, ICO and a short video from the vector kit, using the Chrome or Edge already on the machine over its debugging
 * protocol. Nothing is downloaded and no rendering library is needed. The browser runs headless with a throwaway
 * profile and loads no page from the network.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Cdp, launch } from '../browser.ts';
import { dirname, join } from 'node:path';
import { mark, measure, palette, SOCIAL, words, wrap } from './brand.ts';
import type { BrandInput } from './brand.ts';

interface Session {
  evaluate: <T>(expression: string, timeoutMs?: number) => Promise<T>;
  close: () => Promise<void>;
}

async function open(exe: string): Promise<Session> {
  const browser = await launch(exe, { args: ['--disable-extensions', '--autoplay-policy=no-user-gesture-required'] });
  try {
    const cdp = await Cdp.open(browser.ws, false);
    const { targetInfos } = (await cdp.send('Target.getTargets')) as { targetInfos: { type: string; targetId: string }[] };
    const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId: targetInfos.find((t) => t.type === 'page')!.targetId, flatten: true })) as { sessionId: string };
    return {
      evaluate: async <T>(expression: string, timeoutMs = 60_000) => {
        const r = (await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId, timeoutMs)) as { result: { value?: T }; exceptionDetails?: { exception?: { description?: string }; text?: string } };
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'the browser could not draw it');
        return r.result.value as T;
      },
      close: async () => { cdp.close(); await browser.close(); },
    };
  } catch (err) { await browser.close(); throw err; }
}

const dataUrl = (svg: string): string => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
const bytes = (url: string): Buffer => Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');

/** An .ico that holds PNG images, which every current system reads. */
export function ico(pngs: { size: number; data: Buffer }[]): Buffer {
  const head = Buffer.alloc(6 + pngs.length * 16);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pngs.length, 4);
  let offset = head.length;
  pngs.forEach((p, i) => {
    const at = 6 + i * 16;
    head.writeUInt8(p.size >= 256 ? 0 : p.size, at);
    head.writeUInt8(p.size >= 256 ? 0 : p.size, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(p.data.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += p.data.length;
  });
  return Buffer.concat([head, ...pngs.map((p) => p.data)]);
}

export const EXPORTS: [string, string, number, number][] = [
  ...[16, 32, 48, 180, 192, 512].map((s): [string, string, number, number] => ['favicon/favicon.svg', `favicon/favicon-${s}.png`, s, s]),
  ['logo/logo.svg', 'logo/logo-512.png', 512, 512], ['app-icon/app-icon.svg', 'app-icon/app-icon-1024.png', 1024, 1024], ['social/avatar.svg', 'social/avatar-400.png', 400, 400],
  ...SOCIAL.map(([name, w, h]): [string, string, number, number] => [`social/${name}.svg`, `social/${name}.png`, w, h]),
];

/** One SVG as a PNG or a JPEG. */
export async function rasterize(svg: string, w: number, h: number, type: string, browser: string): Promise<Buffer> {
  const session = await open(browser);
  try {
    return bytes(await session.evaluate<string>(`new Promise((ok, fail) => { const i = new Image(); i.onload = () => { const c = document.createElement('canvas'); c.width = ${w}; c.height = ${h}; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, ${w}, ${h}); x.drawImage(i, 0, 0, ${w}, ${h}); ok(c.toDataURL('${type === 'image/jpeg' ? 'image/jpeg' : 'image/png'}', 0.92)); }; i.onerror = () => fail(new Error('could not draw the card')); i.src = '${dataUrl(svg)}'; })`));
  } finally { await session.close(); }
}

export async function exportImages(dir: string, browser: string): Promise<string[]> {
  const session = await open(browser);
  const written: string[] = [];
  try {
    for (const [from, to, w, h] of EXPORTS) {
      const url = await session.evaluate<string>(`new Promise((ok, fail) => { const i = new Image(); i.onload = () => { const c = document.createElement('canvas'); c.width = ${w}; c.height = ${h}; c.getContext('2d').drawImage(i, 0, 0, ${w}, ${h}); ok(c.toDataURL('image/png')); }; i.onerror = () => fail(new Error('could not draw ${from}')); i.src = '${dataUrl(readFileSync(join(dir, from), 'utf8'))}'; })`);
      mkdirSync(dirname(join(dir, to)), { recursive: true });
      writeFileSync(join(dir, to), bytes(url));
      written.push(to);
    }
    writeFileSync(join(dir, 'favicon', 'favicon.ico'), ico([16, 32, 48].map((size) => ({ size, data: readFileSync(join(dir, 'favicon', `favicon-${size}.png`)) }))));
    written.push('favicon/favicon.ico');
  } finally {
    await session.close();
  }
  return written;
}

// ---- video ---------------------------------------------------------------------------------------------------------

/** One still per scene as SVG: the opening, each point, the close. The browser moves between them. */
export function scenes(input: BrandInput, w: number, h: number): string[] {
  const p = palette(input.color);
  const frame = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;
  const centred = (text: string, y: number, height: number, color: string) => words(text, w / 2 - (measure(text) * height) / 28, y, height, color, 1.9);
  const fit = (text: string, height: number) => Math.min(height, (w * 0.84 * 14) / measure(text));
  const logo = (y: number, size: number) => `<g transform="translate(${w / 2 - size / 2} ${y}) scale(${size / 100})">${mark(input, p, 'color', 's')}</g>`;
  const block = (text: string, y: number, height: number, color: string) => wrap(text, height, w * 0.8).map((line, i) => centred(line, y + i * height * 1.9, height, color)).join('');
  const opening = frame(logo(h * 0.2, h * 0.3) + centred(input.name, h * 0.62, fit(input.name, h * 0.09), '#ffffff'));
  const points = input.points.slice(0, 5).map((point, i) => {
    const lines = wrap(point, h * 0.065, w * 0.8).length;
    return frame(centred(`${i + 1}`, h * 0.2, h * 0.12, p.accent) + block(point, h * 0.5 - (lines - 1) * h * 0.05, h * 0.065, '#ffffff'));
  });
  const close = frame(logo(h * 0.12, h * 0.2) + centred(input.name, h * 0.42, fit(input.name, h * 0.075), '#ffffff') + (fit(input.tagline, h * 0.045) >= h * 0.033 ? centred(input.tagline, h * 0.62, fit(input.tagline, h * 0.045), p.accent) : block(input.tagline, h * 0.62, h * 0.045, p.accent)));
  return [opening, ...points, close];
}

export const VIDEO_TYPES = ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1.42E01E', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8'];
/** A data URL shorter than this holds a container header at most. */
const MINIMUM_URL = 4000;

/** Records the scenes with a slow rise and cross-fade. Takes as long as the video is. */
export async function renderVideo(input: BrandInput, out: string, browser: string, o: { width?: number; height?: number; secondsPerScene?: number } = {}): Promise<{ file: string; seconds: number; bytes: number }> {
  const w = o.width ?? 1280;
  const h = o.height ?? 720;
  const each = o.secondsPerScene ?? 3;
  const stills = scenes(input, w, h).map(dataUrl);
  const p = palette(input.color);
  const seconds = stills.length * each;
  const session = await open(browser);
  // A browser can report a format as supported and then record nothing, so each is tried until one has content.
  const record = (wanted: string) => session.evaluate<{ type: string; length: number }>(`(async () => {
      if (!MediaRecorder.isTypeSupported('${wanted}')) return { type: '${wanted}', length: 0 };
      const load = (src) => new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error('could not draw a scene')); i.src = src; });
      // Each scene is rasterized once: redrawing vector images on every frame is too slow to record.
      const images = (await Promise.all(${JSON.stringify(stills)}.map(load))).map((i) => { const c = document.createElement('canvas'); c.width = ${w}; c.height = ${h}; c.getContext('2d').drawImage(i, 0, 0); return c; });
      const canvas = document.createElement('canvas'); canvas.width = ${w}; canvas.height = ${h}; document.body.appendChild(canvas);
      const ctx = canvas.getContext('2d');
      const type = '${wanted}';
      canvas.getContext('2d').fillRect(0, 0, 1, 1);
      const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: type, videoBitsPerSecond: 2500000 });
      const chunks = [];
      recorder.ondataavailable = (e) => chunks.push(e.data);
      const done = new Promise((ok) => { recorder.onstop = ok; });
      const each = ${each * 1000}, total = each * images.length, fade = Math.min(450, each / 4);
      const ease = (t) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
      const draw = (at) => {
        ctx.globalAlpha = 1; ctx.fillStyle = '${p.field}'; ctx.fillRect(0, 0, ${w}, ${h});
        const glow = ctx.createRadialGradient(${w} * (0.2 + 0.6 * at / total), 0, 0, ${w} * (0.2 + 0.6 * at / total), 0, ${w} * 0.8);
        glow.addColorStop(0, '${p.primary}88'); glow.addColorStop(1, '${p.primary}00'); ctx.fillStyle = glow; ctx.fillRect(0, 0, ${w}, ${h});
        const i = Math.min(images.length - 1, Math.floor(at / each)), local = at - i * each;
        const inn = ease(local / fade), out = i === images.length - 1 ? 1 : ease((each - local) / fade);
        ctx.globalAlpha = Math.min(inn, out); ctx.drawImage(images[i], 0, (1 - inn) * 26);
        ctx.globalAlpha = 1; ctx.fillStyle = '${p.accent}'; ctx.fillRect(0, ${h} - 5, ${w} * at / total, 5);
      };
      draw(0); recorder.start(250);
      await new Promise((ok) => { const start = performance.now(); const tick = () => { const at = performance.now() - start; draw(Math.min(at, total - 1)); if (at < total) setTimeout(tick, 1000 / 30); else ok(); }; tick(); });
      recorder.stop(); await done;
      const blob = new Blob(chunks, { type });
      if (!blob.size) return { type, length: 0 };
      window.__video = await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });
      return { type, length: window.__video.length };
    })()`, seconds * 1000 + 90_000);
  try {
    let result = { type: '', length: 0 };
    for (const wanted of VIDEO_TYPES) {
      result = await record(wanted);
      if (result.length > MINIMUM_URL) break;
    }
    if (result.length <= MINIMUM_URL) throw new Error('the browser recorded no video in any format; try another browser with ONECREW_BROWSER');
    // In pieces: one message holding a whole video is too large for the debugging connection.
    let data = '';
    for (let at = 0; at < result.length; at += 524_288) data += await session.evaluate<string>(`window.__video.slice(${at}, ${at + 524_288})`);
    const file = out.replace(/\.(mp4|webm)$/i, '') + (result.type.startsWith('video/mp4') ? '.mp4' : '.webm');
    const video = bytes(data);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, video);
    return { file, seconds, bytes: video.length };
  } finally {
    await session.close();
  }
}
