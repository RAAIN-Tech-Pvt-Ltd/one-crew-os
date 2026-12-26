/**
 * Which releases are newer than this copy. One request a day to the public repository's list of releases, with nothing
 * about the person or their work in it; the answer is kept in the data folder, and everything that shows it reads that.
 */
import { join } from 'node:path';
import { VERSION } from '../daemon/supervisor.ts';
import { SOURCE } from '../npm-package.ts';
import { dataHome } from '../paths.ts';
import { readJson, writeJsonAtomic } from '../state.ts';

export interface Release { version: string; url: string; at: string; notes: string }
interface Kept { triedAt?: number; checkedAt?: number; releases?: Release[]; problem?: string; off?: boolean }
export interface CheckSeams { home?: string; now?: () => number; fetch?: typeof fetch; env?: NodeJS.ProcessEnv; version?: string }

const DAY = 24 * 60 * 60_000, HOUR = 60 * 60_000;
const file = (home: string): string => join(home, 'updates.json');
const kept = (home: string): Kept => readJson<Kept>(file(home), {});

const parts = (v: string): { n: number[]; pre: string[] } | undefined => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v);
  return m ? { n: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4]?.split('.') ?? [] } : undefined;
};
export const isVersion = (v: string): boolean => parts(v) !== undefined;

/** Below zero when `a` is older than `b`, by the rules of semver.org. */
export function compareVersions(a: string, b: string): number {
  const x = parts(a), y = parts(b);
  if (!x || !y) throw new Error(`not a version: ${x ? b : a}`);
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i]! - y.n[i]!;
  // A finished version is newer than any of its pre-releases.
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i];
    if (p === q) continue;
    if (p === undefined || q === undefined) return p === undefined ? -1 : 1;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** Why nothing is asked by itself; undefined when it is. */
export function checksOff(home: string = dataHome(), env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.ONECREW_NO_UPDATE_CHECK) return 'ONECREW_NO_UPDATE_CHECK is set';
  if (env.CI || env.NODE_TEST_CONTEXT) return 'this is an automated run';
  return kept(home).off ? 'the daily check was turned off' : undefined;
}
export const setChecks = (on: boolean, home: string = dataHome()): void => writeJsonAtomic(file(home), { ...kept(home), off: !on });

/** What a release says it changed, without how to install it and without anything that moves a terminal's cursor. */
const notesOf = (body: string): string => body.replace(/\r/g, '').split('\n### Install this version')[0]!.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, 6000);

/** Asks when a day has passed, or an hour after a failure; `force` asks now. Never throws: the reason is kept and shown. */
export async function checkReleases(force = false, s: CheckSeams = {}): Promise<void> {
  const home = s.home ?? dataHome(), now = (s.now ?? Date.now)(), was = kept(home), version = s.version ?? VERSION;
  if (!force && (checksOff(home, s.env) || now - (was.checkedAt ?? 0) < DAY || now - (was.triedAt ?? 0) < HOUR)) return;
  try {
    const r = await (s.fetch ?? fetch)(`${SOURCE.replace('https://github.com/', 'https://api.github.com/repos/')}/releases?per_page=30`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'onecrew' }, signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) throw new Error(r.status === 403 || r.status === 429 ? 'GitHub is limiting requests from this network; try again in an hour' : `GitHub answered ${r.status}`);
    const all = (await r.json()) as { tag_name?: string; html_url?: string; published_at?: string; body?: string | null; draft?: boolean; prerelease?: boolean }[];
    // Someone on a finished version is not moved to one that is still being tried out.
    const early = version.startsWith('0.') || version.includes('-');
    const releases = all.filter((x) => !x.draft && isVersion(x.tag_name ?? '') && (early || (!x.prerelease && !x.tag_name!.includes('-'))))
      .map((x) => ({ version: x.tag_name!.replace(/^v/, ''), url: x.html_url?.startsWith(`${SOURCE}/`) ? x.html_url : `${SOURCE}/releases`, at: x.published_at ?? '', notes: notesOf(x.body ?? '') }))
      .sort((a, b) => compareVersions(b.version, a.version));
    writeJsonAtomic(file(home), { off: kept(home).off, triedAt: now, checkedAt: now, releases });
  } catch (e) {
    const m = (e as Error).name === 'TimeoutError' ? 'GitHub did not answer in time' : (e as Error).message;
    writeJsonAtomic(file(home), { ...kept(home), triedAt: now, problem: m === 'fetch failed' ? 'GitHub could not be reached; is this computer online?' : m });
  }
}

export interface Known { version: string; newer: Release[]; checkedAt?: number; problem?: string; off?: string }
/** What the last check found, newest first. Reads one small file and asks nobody. */
export function known(s: Pick<CheckSeams, 'home' | 'version' | 'env'> = {}): Known {
  const home = s.home ?? dataHome(), k = kept(home), version = s.version ?? VERSION, off = checksOff(home, s.env);
  return {
    version, newer: (k.releases ?? []).filter((r) => compareVersions(r.version, version) > 0),
    ...(k.checkedAt ? { checkedAt: k.checkedAt } : {}), ...(k.problem ? { problem: k.problem } : {}), ...(off ? { off } : {}),
  };
}
/** The version a header offers, or undefined. */
export const newest = (s: Pick<CheckSeams, 'home' | 'version'> = {}): string | undefined => known(s).newer[0]?.version;
