/**
 * A port range for each person on a shared server (#267, slice 1). Two people starting the same project would both
 * get the port it names by default, and the second start fails. When the server's administrator sets
 * `ONECREW_PORT_RANGE` for every account, onecrew gives each project it starts a `PORT` from that person's own range,
 * remembers it, and gives the same project the same port next time if it is still free.
 *
 *   ONECREW_PORT_RANGE=auto          100 ports from 20000 up, placed by the account's user id
 *   ONECREW_PORT_RANGE=21000-21099   an explicit range, for an administrator who hands out ranges by hand
 *
 * Unset (every laptop), nothing changes: no `PORT` is set and projects use their own. A `PORT` the person set
 * themselves is kept. Only projects that read `PORT` follow it; one that hard-codes its port still collides, and
 * `ports` and `free <port>` say so.
 */
import { createServer } from 'node:net';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from './state.ts';

export const RANGE_ENV = 'ONECREW_PORT_RANGE';
export const AUTO_BASE = 20000;
export const AUTO_SIZE = 100;
/** How many ranges of AUTO_SIZE fit between AUTO_BASE and 65000; user ids that differ by a multiple of this share one. */
export const AUTO_SLOTS = Math.floor((65000 - AUTO_BASE) / AUTO_SIZE);

export interface PortRange { start: number; end: number }

/** The range a setting gives this account, or null when there is none. A malformed setting throws, naming it. */
export function rangeFrom(setting: string | undefined, uid: number | null): PortRange | null {
  const s = (setting ?? '').trim().toLowerCase();
  if (!s || s === 'off') return null;
  if (s === 'auto') {
    if (uid === null) return null;
    const start = AUTO_BASE + (uid % AUTO_SLOTS) * AUTO_SIZE;
    return { start, end: start + AUTO_SIZE - 1 };
  }
  const m = /^(\d{4,5})-(\d{4,5})$/.exec(s);
  const start = Number(m?.[1]); const end = Number(m?.[2]);
  if (!m || start < 1024 || end > 65535 || start > end) {
    throw new Error(`${RANGE_ENV}=${setting} is not a port range: use auto, or two ports from 1024 to 65535 such as 21000-21099`);
  }
  return { start, end };
}

/** True when nothing listens on `port` on any address: a project may bind 0.0.0.0, 127.0.0.1 or both. */
export async function portFree(port: number): Promise<boolean> {
  // Windows lets the wildcard address bind while another program holds 127.0.0.1, so each is tried.
  for (const host of ['127.0.0.1', '0.0.0.0', undefined]) if (!(await binds(port, host))) return false;
  return true;
}

function binds(port: number, host: string | undefined): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.listen({ port, host, exclusive: true }, () => s.close(() => resolve(true)));
  });
}

export const portsFile = (home: string): string => join(home, 'ports.json');

type Assigned = Record<string, number>;

/**
 * A port in `range` for `key` (a workspace and project): the one it had before if it is still in range and free,
 * otherwise the first free port no other project of this person holds. Ports held by another project are used only
 * when nothing else is free. Throws when the whole range is in use.
 */
export async function allocatePort(file: string, key: string, range: PortRange, free: (p: number) => Promise<boolean> = portFree): Promise<number> {
  const assigned = readJson<Assigned>(file, {});
  const within = (p: number | undefined): p is number => typeof p === 'number' && p >= range.start && p <= range.end;
  const held = new Set(Object.entries(assigned).filter(([k, p]) => k !== key && within(p)).map(([, p]) => p));
  const order: number[] = [];
  if (within(assigned[key])) order.push(assigned[key]);
  for (let p = range.start; p <= range.end; p++) if (p !== assigned[key] && !held.has(p)) order.push(p);
  for (const p of held) order.push(p);
  for (const p of order) {
    if (await free(p)) {
      for (const [k, q] of Object.entries(assigned)) if (q === p && k !== key) delete assigned[k];
      assigned[key] = p;
      writeJsonAtomic(file, assigned);
      return p;
    }
  }
  throw new Error(`every port in your range ${range.start}-${range.end} is in use; stop a project, or ask the administrator for a wider ${RANGE_ENV}`);
}

/**
 * The environment a project starts with: `PORT` from the person's range when a range is set and `PORT` is not, with a
 * line saying so for the project's log. Anything else comes back unchanged.
 */
export async function withPort(
  env: Record<string, string | undefined>, key: string, home: string, uid: number | null, free?: (p: number) => Promise<boolean>,
): Promise<{ env: Record<string, string | undefined>; note?: string }> {
  const range = rangeFrom(env[RANGE_ENV], uid);
  if (!range || env.PORT) return { env };
  const port = await allocatePort(portsFile(home), key, range, free);
  return { env: { ...env, PORT: String(port) }, note: `PORT=${port}, from your port range ${range.start}-${range.end}` };
}
