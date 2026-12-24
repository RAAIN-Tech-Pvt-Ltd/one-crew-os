/**
 * What a version number promises, said when a release is planned: which scheme suits the project, and what is
 * surprising about the number asked for. Advice only; the person's number stands unless it goes backwards.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readJson } from '../state.ts';

export type Scheme = 'semver' | 'calver';

export const VERSION_GUIDE = `How to number a release

  Semantic versioning, MAJOR.MINOR.PATCH (semver.org)    for libraries, APIs, command line tools, desktop and mobile apps
    0.1.0, 0.2.0 ...   before the first release you promise to keep working: anything may still change
    1.0.0              the first stable release: people can rely on it from here
    1.0.1              a fix          1.1.0  something new          2.0.0  something that breaks what people do

  Calendar versioning, YEAR.MONTH.NUMBER (calver.org)    for websites and hosted services, where only the newest runs
    2026.12.0          the first release of December 2026; 2026.12.1 the next one that month

  Choose once. Set "release": { "scheme": "semver" or "calver" } in .onecrew/standards.json.
  A published number is never reused or lowered.`;

/** Which scheme suits what is in the folder, and why. */
export function recommendScheme(root: string): { scheme: Scheme; why: string } {
  if (['pubspec.yaml', 'android', 'ios'].some((f) => existsSync(join(root, f)))) return { scheme: 'semver', why: 'app stores need a number that only goes up' };
  const pkg = readJson<{ private?: boolean; bin?: unknown; exports?: unknown; scripts?: { start?: string } }>(join(root, 'package.json'), {});
  if (pkg.bin || pkg.exports) return { scheme: 'semver', why: 'other people install this and need to know what will break' };
  if (pkg.private && pkg.scripts?.start) return { scheme: 'calver', why: 'it looks like a service you run yourself, where only the newest version exists' };
  return { scheme: 'semver', why: 'it is the safe choice when others may depend on it' };
}

const parts = (v: string): number[] => v.split('.').map(Number);
export const isBehind = (version: string, last: string): boolean => {
  const [a, b] = [parts(version), parts(last)];
  return (a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!) <= 0;
};

/** The next calendar version: the same month counts up, a new month starts at 0. */
export function calendarVersion(last: string | null, now: Date): string {
  const month = `${now.getFullYear()}.${now.getMonth() + 1}`;
  return last?.startsWith(`${month}.`) ? `${month}.${parts(last)[2]! + 1}` : `${month}.0`;
}

/** What a person should know before shipping this number; empty when nothing is unusual. */
export function versionNotes(version: string, last: string | null, scheme: Scheme): string[] {
  const [major, minor] = parts(version) as [number, number];
  if (scheme === 'calver') return major >= 2000 && minor >= 1 && minor <= 12 ? [] : [`${version} is not YEAR.MONTH.NUMBER, which this project uses (release guide)`];
  if (major >= 2000) return [`${version} reads as a date, but this project uses MAJOR.MINOR.PATCH (release guide)`];
  const out: string[] = [];
  if (!last) {
    out.push(major === 0
      ? `${version} is a pre-release number: it says things may still change. Use 1.0.0 for the first release you promise to keep working.`
      : `This is the first release, and ${version} says it is stable. If it is still changing, start at 0.1.0.`);
    return out;
  }
  const [was, wasMinor, wasPatch] = parts(last) as [number, number, number];
  if (was === 0 && major === 1) out.push('1.0.0 is your first stable release: from here, a breaking change needs 2.0.0.');
  const steps = [`${was + 1}.0.0`, `${was}.${wasMinor + 1}.0`, `${was}.${wasMinor}.${wasPatch + 1}`];
  if (!steps.includes(version)) out.push(`${version} skips numbers after ${last}; the usual next ones are ${steps.reverse().join(', ')}.`);
  return out;
}
