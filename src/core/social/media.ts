/**
 * The pictures and videos of a post, in this order: files the plan names, a brand kit card, clips of the company's own
 * videos, then made media when the plan allows it and a generator is connected. Each file is fitted to its platform,
 * kept by its hash beside the posts, and says where it came from.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdtempSync, openSync, readFileSync, readSync, closeSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, sep } from 'node:path';
import { promisify } from 'node:util';
import { postCard, type BrandInput } from '../assets/brand.ts';
import { kitFolder, visualsRoot } from '../assets/cli.ts';
import { rasterize } from '../assets/render.ts';
import { findBrowser } from '../browser.ts';
import { LIMITS, type PlatformLimits } from './platforms.ts';
import { platformOf, type MediaFile, type MediaWanted, type Platform, type Variant } from './types.ts';

const run = promisify(execFile);

/** A service that makes a picture or a video from words. None ships with the product: which one to use is the company's choice. */
export interface MediaGenerator {
  readonly name: string;
  generate(o: { kind: 'image' | 'video'; prompt: string; width: number; height: number }): Promise<{ bytes: Buffer; type: string }>;
}
/** Draws an SVG as an image file. */
export type Render = (svg: string, width: number, height: number, type: string) => Promise<Buffer>;
export interface MediaTools { generator?: MediaGenerator; render?: Render; brand?: BrandInput | null }

const TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska' };
const EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'video/mp4': '.mp4' };
export const typeOf = (file: string): string => TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
const isVideo = (type: string): boolean => type.startsWith('video/');

/** Width and height of a PNG or a JPEG from its first bytes, or undefined for anything else. */
export function imageSize(file: string): { width: number; height: number } | undefined {
  const b = Buffer.alloc(256 * 1024);
  const fd = openSync(file, 'r');
  let n = 0;
  try { n = readSync(fd, b, 0, b.length, 0); } finally { closeSync(fd); }
  if (n > 24 && b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (n > 4 && b.readUInt16BE(0) === 0xffd8) {
    for (let i = 2; i + 9 < n;) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
      i += 2 + (marker === 0xff || (marker >= 0xd0 && marker <= 0xd9) ? 0 : b.readUInt16BE(i + 2));
    }
  }
  return undefined;
}

const NEEDS_FFMPEG = 'ffmpeg is needed to cut or convert it; install it, or name a file that already fits';
async function ffmpeg(args: string[]): Promise<void> {
  try { await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args], { timeout: 10 * 60_000, windowsHide: true, maxBuffer: 1 << 20 }); } catch (e) {
    const x = e as NodeJS.ErrnoException & { stderr?: string };
    throw new Error(x.code === 'ENOENT' ? NEEDS_FFMPEG : `ffmpeg could not make it: ${(x.stderr ?? x.message).trim().split('\n').at(-1)}`);
  }
}
/** What a video or an image is, as ffprobe reads it. */
async function probeFile(file: string): Promise<{ width: number; height: number; seconds?: number }> {
  try {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], { timeout: 60_000, windowsHide: true });
    const v = JSON.parse(stdout) as { streams?: { width: number; height: number }[]; format?: { duration?: string } };
    const s = v.streams?.[0];
    if (!s) throw new Error('it holds no picture');
    const seconds = Number(v.format?.duration);
    return { width: s.width, height: s.height, ...(seconds > 0 ? { seconds } : {}) };
  } catch (e) { throw new Error((e as NodeJS.ErrnoException).code === 'ENOENT' ? NEEDS_FFMPEG : `it could not be read: ${(e as Error).message.trim().split('\n').at(-1)}`); }
}

const sha256 = async (file: string): Promise<string> => { const h = createHash('sha256'); for await (const part of createReadStream(file)) h.update(part as Buffer); return h.digest('hex'); };

/** Even sides, as video encoders want them. */
const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2);

/** Cuts `seconds` from `start` and frames the middle of the picture in the shape the platform shows. */
export async function cutClip(from: string, to: string, o: { start: number; seconds: number; shape: readonly [number, number] }): Promise<void> {
  const [w, h] = o.shape;
  const size = w > h ? [1920, 1080] : w === h ? [1080, 1080] : [1080, 1920];
  await ffmpeg(['-ss', String(o.start), '-t', String(o.seconds), '-i', from, '-vf', `crop='min(iw,ih*${w}/${h})':'min(ih,iw*${h}/${w})',scale=${size[0]}:${size[1]},setsar=1`, '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', '-map_metadata', '-1', to]);
}

export class MediaBox {
  private readonly tmp: string;
  private readonly root: string;
  private readonly dir: string;
  private readonly tools: MediaTools;
  constructor(root: string, dir: string, tools: MediaTools = {}) { this.root = root; this.dir = dir; this.tools = tools; this.tmp = mkdtempSync(join(tmpdir(), 'onecrew-media-')); }
  close(): void { rmSync(this.tmp, { recursive: true, force: true }); }

  /** A file of the repository, also when a link inside it points elsewhere: that is refused. */
  private inRepo(path: string): string {
    const at = join(this.root, path);
    if (!existsSync(at) || !statSync(at).isFile()) throw new Error(`${path} was not found`);
    if (!realpathSync(at).startsWith(realpathSync(this.root) + sep)) throw new Error(`${path} leads outside this repository`);
    return at;
  }

  private async keep(file: string, more: Pick<MediaFile, 'alt' | 'origin' | 'from'>): Promise<MediaFile> {
    const type = typeOf(file);
    const hash = await sha256(file);
    const name = `${hash}${extname(file).toLowerCase()}`;
    if (!existsSync(join(this.dir, name))) copyFileSync(file, join(this.dir, name));
    const size = isVideo(type) ? await probeFile(file) : imageSize(file) ?? await probeFile(file);
    return { file: name, sha256: hash, bytes: statSync(file).size, type, ...size, ...more };
  }

  /** An image as the platform takes it: its own bytes when they fit, otherwise cropped to the nearest shape and made a JPEG. */
  private async image(from: string, path: string, l: PlatformLimits, alt: string): Promise<MediaFile> {
    const size = imageSize(from) ?? await probeFile(from);
    const ratio = size.width / size.height;
    const shape = Math.min(l.ratio[1], Math.max(l.ratio[0], ratio));
    if (l.imageTypes.includes(typeOf(from)) && statSync(from).size <= l.imageBytes && Math.abs(shape - ratio) < 0.005) return this.keep(from, { alt, origin: 'asset', from: path });
    const type = l.imageTypes.includes('image/jpeg') ? '.jpg' : '.png';
    const w = even(ratio > shape ? size.height * shape : size.width), h = even(ratio > shape ? size.height : size.width / shape);
    const to = join(this.tmp, `${createHash('sha256').update(path + l.name).digest('hex').slice(0, 16)}${type}`);
    await ffmpeg(['-i', from, '-frames:v', '1', '-vf', `crop=${w}:${h},scale='min(${w},2048)':-2`, '-q:v', '3', to]);
    return this.keep(to, { alt, origin: 'asset', from: path });
  }

  private async clip(path: string, start: number, seconds: number, l: PlatformLimits, alt: string, origin: 'asset' | 'clip'): Promise<MediaFile> {
    const from = this.inRepo(path);
    const to = join(this.tmp, `${createHash('sha256').update(`${path}${start}${seconds}${l.name}`).digest('hex').slice(0, 16)}.mp4`);
    // A video named as it is and that already fits is used untouched.
    if (origin === 'asset' && typeOf(from) === 'video/mp4') {
      const v = await probeFile(from);
      if ((v.seconds ?? 0) <= l.videoSeconds[1] && statSync(from).size <= l.videoBytes) return this.keep(from, { alt, origin, from: path });
    }
    const length = Math.min(seconds, l.videoSeconds[1]);
    if (!existsSync(to)) await cutClip(from, to, { start, seconds: length, shape: l.clip });
    return this.keep(to, { alt, origin, from: origin === 'clip' ? `${path}@${start}+${length}` : path });
  }

  private brand(): BrandInput | null {
    if (this.tools.brand !== undefined) return this.tools.brand;
    const dir = kitFolder(visualsRoot(this.root), this.root.split(/[\\/]/).at(-1)!);
    try { return JSON.parse(readFileSync(join(dir, 'brand.json'), 'utf8')) as BrandInput; } catch { return null; }
  }

  private async card(platform: Platform, words: string): Promise<MediaFile> {
    const brand = this.brand();
    if (!brand) throw new Error('there is no brand kit: onecrew assets init --name "<name>"');
    const [w, h] = platform === 'instagram' ? [1080, 1080] : [1200, 630];
    const type = LIMITS[platform].imageTypes.includes('image/png') ? 'image/png' : 'image/jpeg';
    const browser = this.tools.render ? '' : findBrowser();
    if (browser === null) throw new Error('Chrome or Edge is needed to draw a brand card; install one, or set ONECREW_BROWSER to its path');
    const svg = postCard(brand, words, w, h);
    const bytes = this.tools.render ? await this.tools.render(svg, w, h, type) : await rasterize(svg, w, h, type, browser);
    const to = join(this.tmp, `card-${platform}${EXT[type]}`);
    writeFileSync(to, bytes);
    return this.keep(to, { alt: `${brand.name}: ${words}`, origin: 'brand', from: 'brand kit' });
  }

  private async made(platform: Platform, topic: string, alt: string): Promise<MediaFile> {
    const g = this.tools.generator;
    if (!g) throw new Error('the plan allows made media, but no generator is connected');
    const l = LIMITS[platform];
    const kind = l.needs === 'video' ? 'video' : 'image';
    const [width, height] = kind === 'video' ? [1080, 1920] : platform === 'instagram' ? [1080, 1080] : [1200, 630];
    const r = await g.generate({ kind, prompt: `${topic}. ${alt}`.slice(0, 1000), width, height });
    if (!EXT[r.type]) throw new Error(`${g.name} answered with ${r.type}, which no platform takes`);
    const to = join(this.tmp, `made-${platform}${EXT[r.type]}`);
    writeFileSync(to, r.bytes);
    return this.keep(to, { alt, origin: 'generated', from: g.name });
  }

  /** The media of one account's post. A platform that takes videos only skips the pictures. */
  async forPlatform(platform: Platform, wanted: MediaWanted | undefined, topic: string, alt: string): Promise<MediaFile[]> {
    if (!wanted) return [];
    const l = LIMITS[platform];
    const named = wanted.assets ?? [];
    const pictures = named.filter((a) => !isVideo(typeOf(a))), videos = named.filter((a) => isVideo(typeOf(a)));
    if (l.images && pictures.length) return Promise.all(pictures.slice(0, l.images).map((a) => this.image(this.inRepo(a), a, l, alt)));
    if (videos.length) return [await this.clip(videos[0]!, 0, l.videoSeconds[1], l, alt, 'asset')];
    if (l.images && wanted.brand) return [await this.card(platform, topic)];
    const c = wanted.clips?.[0];
    if (c) return [await this.clip(c.file, c.start, c.seconds, l, alt, 'clip')];
    if (wanted.generate) return [await this.made(platform, topic, alt)];
    return [];
  }
}

/** What is wrong with the media of a version, for the platforms they go to. */
export function mediaProblems(variants: readonly Variant[]): string[] {
  return variants.flatMap((v) => {
    const l = LIMITS[platformOf(v.account)];
    const say = (t: string): string => `${v.account}: ${t}`;
    const out: string[] = [];
    const videos = v.media.filter((m) => isVideo(m.type)), images = v.media.length - videos.length;
    if (l.needs === 'media' && !v.media.length) out.push(say(`${l.name} takes no post without a picture or a video; add one to the plan (--asset, --brand or --clip)`));
    if (l.needs === 'video' && !videos.length) out.push(say(`${l.name} takes videos only; add one to the plan (--asset or --clip)`));
    if (images > l.images) out.push(say(`${images} pictures; ${l.name} takes ${l.images}`));
    if (videos.length > 1 || (videos.length && images)) out.push(say('a post holds pictures or one video, not both'));
    for (const m of v.media) {
      if (!m.alt.trim()) out.push(say(`${m.from} has no words for people who cannot see it`));
      if (isVideo(m.type)) {
        const s = m.seconds ?? 0;
        if (s < l.videoSeconds[0] || s > l.videoSeconds[1] + 0.5) out.push(say(`the video is ${Math.round(s * 10) / 10} seconds; ${l.name} takes ${l.videoSeconds[0]} to ${l.videoSeconds[1]}`));
        if (m.bytes > l.videoBytes) out.push(say(`the video is too large for ${l.name}`));
      } else if (!l.imageTypes.includes(m.type) || m.bytes > l.imageBytes) out.push(say(`${m.from} is ${m.type} of ${Math.ceil(m.bytes / 1024)} KB, which ${l.name} does not take`));
    }
    return out;
  });
}

export const hasGenerated = (variants: readonly Variant[]): boolean => variants.some((v) => v.media.some((m) => m.origin === 'generated'));
