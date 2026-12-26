/**
 * The versions a company server can run beside the one in its image. `deploy/company/start.mjs` starts the chosen one,
 * and goes back by itself when a new one does not come up. Both read and write `current.json`; that starter is part of
 * the image, so a change to the shape of the file raises ONECREW_IMAGE_LEVEL in the Dockerfile.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statfsSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SOURCE } from '../npm-package.ts';
import { readJson, writeJsonAtomic } from '../state.ts';

export interface Current { version: string; image: string; previous: string; trial?: boolean; failed?: { version: string; why: string } }
/** The exit code that asks the starter to start again with the version now chosen. */
export const START_AGAIN = 75;
const ROOM = 300 * 1024 * 1024, MOST = 200 * 1024 * 1024;

const file = (dir: string): string => join(dir, 'current.json');
export const readCurrent = (dir: string): Current | undefined => readJson<Current | undefined>(file(dir), undefined);
export const folderOf = (dir: string, version: string): string => join(dir, 'versions', version);

/** Everyone's account on the server runs this code, so they may read it; only the server's own may change it. */
function readable(path: string): void {
  const st = lstatSync(path);
  if (st.isSymbolicLink()) return;
  chmodSync(path, st.isDirectory() ? 0o755 : 0o644);
  if (st.isDirectory()) for (const n of readdirSync(path)) readable(join(path, n));
}

export interface ServerSeams {
  fetch?: typeof fetch;
  /** The image's own program folder, whose packages a downloaded version uses. */
  imageDir?: string;
  level?: number;
  say?: (t: string) => void;
}

async function download(url: string, get: typeof fetch): Promise<Buffer> {
  const r = await get(url, { headers: { 'user-agent': 'onecrew' }, signal: AbortSignal.timeout(180_000) });
  if (!r.ok) throw new Error(r.status === 404 ? `the release has no ${url.split('/').at(-1)}` : `${new URL(url).host} answered ${r.status}`);
  if (Number(r.headers.get('content-length') ?? 0) > MOST) throw new Error('the download is larger than a release can be');
  return Buffer.from(await r.arrayBuffer());
}

const starts = (at: string, version: string): boolean => existsSync(join(at, 'bin', 'onecrew.js'))
  && spawnSync(process.execPath, [join(at, 'bin', 'onecrew.js'), '--version'], { encoding: 'utf8', windowsHide: true, timeout: 60_000 }).stdout?.trim() === version;

/** Downloads a release, compares it with the release's checksums, and tries it before it can be chosen. */
export async function fetchVersion(dir: string, version: string, s: ServerSeams = {}): Promise<void> {
  const say = s.say ?? (() => undefined), get = s.fetch ?? fetch, at = folderOf(dir, version), image = s.imageDir ?? '/app';
  if (starts(at, version)) { say(`${version} is already on this server`); return; }
  mkdirSync(join(dir, 'versions'), { recursive: true, mode: 0o755 });
  const free = statfsSync(dir), room = free.bavail * free.bsize;
  if (room < ROOM) throw new Error(`the server's disk has ${Math.round(room / 1048576)} MB free, and an update needs 300`);
  const base = `${SOURCE}/releases/download/v${version}`;
  const [sums, pack] = await Promise.all([download(`${base}/SHA256SUMS`, get), download(`${base}/onecrew-cli.tgz`, get)]);
  const want = sums.toString('utf8').split('\n').map((l) => l.trim().split(/\s+/)).find((l) => l[1] === 'onecrew-cli.tgz')?.[0];
  if (!want || createHash('sha256').update(pack).digest('hex') !== want) throw new Error('the download does not match the checksum of the release, so it was not used');
  say(`downloaded ${version}; it matches the release's checksum`);
  const tmp = `${at}.new`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  try {
    writeFileSync(join(tmp, 'pack.tgz'), pack);
    // A name without a folder: some versions of tar read the drive letter of a full path as a computer's name.
    const un = spawnSync('tar', ['-xzf', 'pack.tgz', '--strip-components=1'], { cwd: tmp, encoding: 'utf8', windowsHide: true });
    if (un.status !== 0) throw new Error(`the release could not be unpacked: ${(un.stderr || un.error?.message || '').trim().split('\n')[0]}`);
    rmSync(join(tmp, 'pack.tgz'));
    const needs = (JSON.parse(readFileSync(join(tmp, 'package.json'), 'utf8')) as { companyServer?: { imageLevel?: number } }).companyServer?.imageLevel ?? 1;
    if (needs > (s.level ?? Number(process.env.ONECREW_IMAGE_LEVEL ?? 1))) throw new Error(`${version} needs a newer image of the server. On the server, run "git pull" and then "docker compose up -d --build"`);
    if (existsSync(join(image, 'node_modules'))) symlinkSync(join(image, 'node_modules'), join(tmp, 'node_modules'), 'junction');
    if (process.platform !== 'win32') readable(tmp);
    if (!starts(tmp, version)) throw new Error(`${version} does not start on this server`);
    rmSync(at, { recursive: true, force: true });
    renameSync(tmp, at);
  } catch (e) { rmSync(tmp, { recursive: true, force: true }); throw e; }
}

/** Chooses a version for the next start, on trial until the server answers with it. */
export function choose(dir: string, version: string, running: string, image: string): void {
  if (version !== image && !existsSync(folderOf(dir, version))) throw new Error(`${version} is no longer on this server`);
  writeJsonAtomic(file(dir), { version, image, previous: running, trial: true } satisfies Current);
}

/** The version that answered is kept, with the one before it; older ones are removed. */
export function confirmVersion(dir: string): void {
  const c = readCurrent(dir);
  // One that did not start is not kept: asked for again, it is downloaded again.
  if (c?.failed && c.failed.version !== c.version) rmSync(folderOf(dir, c.failed.version), { recursive: true, force: true });
  if (!c?.trial) return;
  const { trial: _trial, ...rest } = c;
  writeJsonAtomic(file(dir), rest);
  const all = join(dir, 'versions');
  for (const n of existsSync(all) ? readdirSync(all) : []) if (n !== c.version && n !== c.previous) rmSync(join(all, n), { recursive: true, force: true });
}
