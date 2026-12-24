/**
 * Whether this machine is a shared server (#267). The administrator says so by creating one folder, group-owned by the
 * people who use onecrew here; a laptop never has it, so nothing on a laptop changes. Other accounts' homes are private,
 * so an account cannot find out on its own that others use onecrew too: the folder is how it knows.
 */
import { statSync } from 'node:fs';
import { hostname } from 'node:os';
import { currentPerson, type Person } from './tenancy.ts';

export const SHARED_DIR_ENV = 'ONECREW_SHARED_DIR';
export const SHARED_DIR = '/var/lib/onecrew';
/** What root runs once to mark this machine as a shared server; each person then joins the group. */
export const MAKE_SHARED = `groupadd -f onecrew && install -d -m 2770 -g onecrew ${SHARED_DIR}`;

/** The shared folder when this machine is a shared server, otherwise null. `ONECREW_SHARED_DIR=off` says it is not. */
export function sharedDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const set = env[SHARED_DIR_ENV];
  if (set === 'off') return null;
  if (!set && platform === 'win32') return null;
  const dir = set || SHARED_DIR;
  try { return statSync(dir).isDirectory() ? dir : null; } catch { return null; }
}

const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+/, '');

/**
 * This machine's runner name when none is given: its host name, in the form a runner name takes. On a shared server
 * every account has the same host name, so each person's runner is the host name and their account name; a job
 * assigned to the host name alone would otherwise run once for every person on the server.
 */
export function runnerName(host: string = hostname(), who: Person | null = currentPerson(), shared: boolean = sharedDir() !== null): string {
  const h = slug(host).slice(0, 40) || 'local';
  if (!shared || !who) return h;
  const u = slug(who.name).replace(/-+$/, '').slice(0, 20) || String(who.uid);
  return `${h.slice(0, 39 - u.length).replace(/-+$/, '') || 'local'}-${u}`;
}
