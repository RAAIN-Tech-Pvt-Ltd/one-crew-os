/**
 * Each person keeps their own onecrew data (#267, slice 1). On a shared server every employee has their own OS account
 * (the deployment the owner chose on 2026-12-14), so `dataHome()` is already theirs. What can still go wrong is a data
 * home or a workspace folder that another account made, most often through a shared `ONECREW_HOME`: then one person's
 * daemon, sessions and agent transcripts would be another's. These checks refuse that instead of mixing the two.
 *
 * A workspace folder records its owner in `owner.json` and is kept private (0700). Opening one that another account
 * owns, by the file system or by that record, is refused, and the workspace registry lists only the caller's own
 * entries. On Windows, which has no numeric user id, the checks do nothing: each Windows account has its own data home.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from './state.ts';

export interface Person { uid: number; name: string }

export class TenancyError extends Error {}

/** The OS account this process runs as, or null where accounts have no numeric id (Windows). */
export function currentPerson(): Person | null {
  if (typeof process.getuid !== 'function') return null;
  let name = String(process.getuid());
  try { name = userInfo().username; } catch { /* an account without a passwd entry keeps its number */ }
  return { uid: process.getuid(), name };
}

interface OwnerRecord { uid: number; name: string; since: string }

export const ownerFile = (dir: string): string => join(dir, 'owner.json');

/** Why `who` may not use `dir`, or null when they may. A missing folder is nobody's yet. */
export function foreignOwner(dir: string, who: Person | null = currentPerson()): string | null {
  if (!who || !existsSync(dir)) return null;
  const st = lstatSync(dir);
  if (st.isSymbolicLink()) return `${dir} is a link, not a folder; remove it and start again`;
  if (st.uid !== who.uid) return `${dir} belongs to another account (user id ${st.uid}); each person keeps their own onecrew data`;
  const rec = readJson<Partial<OwnerRecord>>(ownerFile(dir), {});
  if (typeof rec.uid === 'number' && rec.uid !== who.uid) return `${dir} was set up by ${rec.name ?? `user id ${rec.uid}`}; each person keeps their own onecrew data`;
  return null;
}

/**
 * Makes `dir` this person's: refuses one that belongs to someone else, creates a missing one private, records the owner
 * and takes away any access others had.
 */
export function ownWorkspace(dir: string, who: Person | null = currentPerson()): void {
  if (!who) { mkdirSync(dir, { recursive: true }); return; }
  const why = foreignOwner(dir, who);
  if (why) throw new TenancyError(`${why}. If ONECREW_HOME is set for everyone, unset it so each account uses its own.`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if ((lstatSync(dir).mode & 0o077) !== 0) chmodSync(dir, 0o700);
  if (!existsSync(ownerFile(dir))) writeJsonAtomic(ownerFile(dir), { uid: who.uid, name: who.name, since: new Date().toISOString() } satisfies OwnerRecord);
}

/** Refuses a data home that another account owns: its registry and settings are theirs, not this person's. */
export function ownHome(home: string, who: Person | null = currentPerson()): void {
  if (!who || !existsSync(home)) return;
  const st = lstatSync(home);
  if (st.uid !== who.uid) throw new TenancyError(`${home} belongs to another account (user id ${st.uid}); each person keeps their own onecrew data. If ONECREW_HOME is set for everyone, unset it so each account uses its own.`);
}
