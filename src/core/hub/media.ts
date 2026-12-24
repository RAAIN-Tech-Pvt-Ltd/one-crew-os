/**
 * Pictures of approved posts, for platforms that fetch a picture from a public address instead of taking it (issue 390).
 * The address holds a random token, answers for at most an hour, and is closed as soon as the platform has the picture.
 * Only what is in the picture itself is served: no name, no post and no company.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../state.ts';

export const MEDIA_MS = 3_600_000;
export const MEDIA_BYTES = 8 * 1024 * 1024;
const KEEP = 100;
interface Kept { by: string; type: string; until: number }
const dir = (home: string): string => join(home, 'hub', 'media');
const index = (home: string): string => join(dir(home), 'index.json');
export const MEDIA_PATH = /^\/m\/([A-Za-z0-9_-]{32})\.(jpg|png)$/;
/** What the bytes are, whatever they are called. */
const kindOf = (b: Buffer): string | undefined => (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'image/jpeg' : b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png' : undefined);

/** The pictures still open at `now`; the others are deleted. */
function open(home: string, now: number): Record<string, Kept> {
  const all = readJson<Record<string, Kept>>(index(home), {});
  const live = Object.fromEntries(Object.entries(all).filter(([, k]) => k.until > now));
  for (const t of Object.keys(all)) if (!(t in live)) rmSync(join(dir(home), t), { force: true });
  if (Object.keys(live).length !== Object.keys(all).length) writeJsonAtomic(index(home), live, 0o600);
  return live;
}

/** Opens an address for a picture and gives its path. */
export function hostPicture(home: string, by: string, base64: unknown, now: number): { path: string; until: number } {
  const bytes = Buffer.from(typeof base64 === 'string' ? base64 : '', 'base64');
  const type = kindOf(bytes);
  if (!type) throw new Error('only a JPEG or PNG picture is taken');
  if (bytes.length > MEDIA_BYTES) throw new Error('the picture is larger than 8 MB');
  const live = open(home, now);
  if (Object.keys(live).length >= KEEP) throw new Error('too many pictures are open now; try again in an hour');
  const token = randomBytes(24).toString('base64url'), until = now + MEDIA_MS;
  mkdirSync(dir(home), { recursive: true, mode: 0o700 });
  writeFileSync(join(dir(home), token), bytes, { mode: 0o600 });
  writeJsonAtomic(index(home), { ...live, [token]: { by, type, until } }, 0o600);
  return { path: `/m/${token}.${type === 'image/png' ? 'png' : 'jpg'}`, until };
}
export function pictureAt(home: string, path: string, now: number): { type: string; bytes: Buffer } | undefined {
  const token = MEDIA_PATH.exec(path)?.[1];
  const k = token ? Object.entries(open(home, now)).find(([t]) => t === token)?.[1] : undefined;
  const file = token && k ? join(dir(home), token) : '';
  return k && existsSync(file) ? { type: k.type, bytes: readFileSync(file) } : undefined;
}
/** Closes an address now; only the person who opened it can. */
export function closePicture(home: string, by: string, path: unknown, now: number): boolean {
  const token = MEDIA_PATH.exec(String(path))?.[1], live = open(home, now);
  if (!token || live[token]?.by !== by) return false;
  const { [token]: _, ...rest } = live;
  rmSync(join(dir(home), token), { force: true });
  writeJsonAtomic(index(home), rest, 0o600);
  return true;
}
