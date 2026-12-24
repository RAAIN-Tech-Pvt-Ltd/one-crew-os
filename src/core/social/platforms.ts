/**
 * What each platform takes, as its own documentation says, and how it counts text. A draft is written to these limits and
 * checked against them before anyone is asked. Sources are listed in .docs/social-publishing-plan.md.
 */
import type { Platform } from './types.ts';

export interface PlatformLimits {
  name: string;
  /** The longest text, counted with `lengthOf`. */
  text: number;
  /** The longest title; only a video platform has one. */
  title?: number;
  /** The most pictures in one post; 0 takes none. */
  images: number;
  imageBytes: number;
  imageTypes: readonly string[];
  /** Width divided by height, narrowest and widest. */
  ratio: readonly [number, number];
  /** The shape a clip is cut to. */
  clip: readonly [number, number];
  videoSeconds: readonly [number, number];
  videoBytes: number;
  /** What a post cannot go without. */
  needs?: 'media' | 'video';
  /** Said to the model that writes for it. */
  style: string;
}

const MB = 1024 * 1024, GB = 1024 * MB;
export const LIMITS: Record<Platform, PlatformLimits> = {
  linkedin: { name: 'LinkedIn', text: 3000, images: 20, imageBytes: 8 * MB, imageTypes: ['image/png', 'image/jpeg'], ratio: [0.4, 2.4], clip: [16, 9], videoSeconds: [3, 1800], videoBytes: 500 * MB, style: 'two to five short paragraphs; the first line says why it matters; at most three hashtags at the end' },
  x: { name: 'X', text: 280, images: 4, imageBytes: 5 * MB, imageTypes: ['image/png', 'image/jpeg', 'image/webp'], ratio: [0.33, 3], clip: [16, 9], videoSeconds: [0.5, 140], videoBytes: 512 * MB, style: 'one or two sentences; at most one hashtag; a link counts as 23 characters' },
  facebook: { name: 'Facebook', text: 5000, images: 10, imageBytes: 4 * MB, imageTypes: ['image/png', 'image/jpeg'], ratio: [0.4, 2.4], clip: [9, 16], videoSeconds: [3, 90], videoBytes: 1 * GB, style: 'one to three short paragraphs in plain words; no hashtags' },
  instagram: { name: 'Instagram', text: 2200, images: 10, imageBytes: 8 * MB, imageTypes: ['image/jpeg'], ratio: [0.8, 1.91], clip: [9, 16], videoSeconds: [3, 900], videoBytes: 300 * MB, needs: 'media', style: 'a caption for the picture; the first sentence stands alone; links do not work here, so write none; at most five hashtags' },
  youtube: { name: 'YouTube', text: 4500, title: 100, images: 0, imageBytes: 0, imageTypes: [], ratio: [0.4, 2.4], clip: [9, 16], videoSeconds: [1, 180], videoBytes: 2 * GB, needs: 'video', style: 'a title of up to 100 characters and a description of the video' },
  tiktok: { name: 'TikTok', text: 2200, images: 0, imageBytes: 0, imageTypes: [], ratio: [0.4, 2.4], clip: [9, 16], videoSeconds: [3, 600], videoBytes: 1 * GB, needs: 'video', style: 'a short caption for the video; at most five hashtags' },
};

export const URL_IN_TEXT = /https?:\/\/[^\s<>"')\]]+/g;
const X_URL = 23;
/** X counts these ranges once and every other character twice. */
const LIGHT: readonly (readonly [number, number])[] = [[0, 4351], [8192, 8205], [8208, 8223], [8242, 8247]];

/** How long a text is on a platform. X counts a link as 23, an emoji as 2 and most scripts outside Latin as 2 each. */
export function lengthOf(platform: Platform, text: string): number {
  // TikTok counts UTF-16 units, which is what a string's length is; the others count characters.
  if (platform === 'tiktok') return text.length;
  if (platform !== 'x') return [...text].length;
  let n = 0;
  const rest = text.normalize('NFC').replace(URL_IN_TEXT, () => { n += X_URL; return ''; });
  for (const { segment } of new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(rest)) {
    if (/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(segment)) { n += 2; continue; }
    for (const ch of segment) { const c = ch.codePointAt(0)!; n += LIGHT.some(([a, b]) => c >= a && c <= b) ? 1 : 2; }
  }
  return n;
}
