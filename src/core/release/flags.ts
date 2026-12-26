/**
 * Feature flags as a committed file, `.onecrew/flags.json`: what is open to whom, per environment, and when the flag
 * should be gone. The application reads the file (or what you generate from it); onecrew does not run in your app.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { git, ReleaseError } from './flow.ts';

export interface Flag {
  description: string;
  /** Environment name to open (true) or closed. An environment not listed is closed. */
  on: Record<string, boolean>;
  created: string;
  /** The date by which the flag should be removed from the code. */
  removeBy?: string;
}

export type Flags = Record<string, Flag>;

const file = (root: string): string => join(root, '.onecrew', 'flags.json');
export const readFlags = (root: string): Flags => readRecord<Flags>(file(root), {});

function write(root: string, flags: Flags): void {
  mkdirSync(join(root, '.onecrew'), { recursive: true });
  writeJsonAtomic(file(root), flags);
}

export function addFlag(root: string, name: string, description: string, removeBy: string | undefined, now = new Date()): void {
  if (!/^[a-z][a-z0-9_.-]{1,60}$/.test(name)) throw new ReleaseError('a flag name is lowercase letters, digits, dot, hyphen or underscore');
  if (!description.trim()) throw new ReleaseError('say what the flag opens');
  if (removeBy && Number.isNaN(Date.parse(removeBy))) throw new ReleaseError('--remove-by is a date like 2027-03-01');
  const flags = readFlags(root);
  if (flags[name]) throw new ReleaseError(`flag ${name} already exists`);
  const by = removeBy ?? new Date(now.getTime() + 90 * 86_400_000).toISOString().slice(0, 10);
  write(root, { ...flags, [name]: { description: description.trim().slice(0, 200), on: {}, created: now.toISOString().slice(0, 10), removeBy: by } });
}

export function setFlag(root: string, name: string, env: string, on: boolean): void {
  const flags = readFlags(root);
  const flag = flags[name];
  if (!flag) throw new ReleaseError(`no flag ${name}`);
  write(root, { ...flags, [name]: { ...flag, on: { ...flag.on, [env]: on } } });
}

export function removeFlag(root: string, name: string): void {
  const flags = readFlags(root);
  if (!flags[name]) throw new ReleaseError(`no flag ${name}`);
  delete flags[name];
  write(root, flags);
}

/** Flags past their date, and flags no source file mentions. */
export function checkFlags(root: string, now = new Date()): { stale: string[]; unused: string[] } {
  if (!existsSync(file(root))) return { stale: [], unused: [] };
  const flags = readFlags(root);
  const today = now.toISOString().slice(0, 10);
  const used = (name: string): boolean => {
    try { return !!git(root, 'grep', '-l', '--untracked', '-F', '-e', name, '--', ':!.onecrew', ':!*.md'); } catch { return false; }
  };
  return {
    stale: Object.entries(flags).filter(([, f]) => f.removeBy && f.removeBy < today).map(([n]) => n),
    unused: Object.keys(flags).filter((n) => !used(n)),
  };
}
