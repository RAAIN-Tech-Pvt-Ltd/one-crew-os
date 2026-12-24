/**
 * A role placed on a runner sends its results back by itself through a folder both machines reach (a shared drive):
 * the runner writes its export there after each round that ran a job, and this computer reads every runner's file when
 * it changed, through the same merge as `role import`, so nothing is added twice. The folder is named on each machine
 * and kept in this workspace's own state, never in the repository.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { exportState, mergeRemote, type RoleStore } from './store.ts';

export const RELAY_SUFFIX = '.onecrew-roles';
const RUNNER = /^[A-Za-z0-9][\w.-]{0,62}$/;

interface RelayState { folder?: string; seen: Record<string, number> }
const stateFile = (store: RoleStore): string => join(store.dir, 'relay.json');

export function readRelay(store: RoleStore): RelayState {
  try { const s = JSON.parse(readFileSync(stateFile(store), 'utf8')) as RelayState; return { ...(s.folder ? { folder: s.folder } : {}), seen: s.seen ?? {} }; } catch { return { seen: {} }; }
}

function writeRelay(store: RoleStore, s: RelayState): void {
  mkdirSync(store.dir, { recursive: true });
  writeFileSync(`${stateFile(store)}.tmp`, `${JSON.stringify(s, null, 2)}\n`);
  renameSync(`${stateFile(store)}.tmp`, stateFile(store));
}

/** Names the folder this computer reads runners' results from; `undefined` stops reading. */
export function setRelay(store: RoleStore, folder: string | undefined): void {
  writeRelay(store, folder ? { folder: resolve(folder), seen: {} } : { seen: {} });
}

/** On a runner: writes its export to the folder, replacing its last one in one step. */
export function relayOut(store: RoleStore, runner: string, folder: string): string {
  if (!RUNNER.test(runner)) throw new Error(`not a runner name: ${runner}`);
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${runner}${RELAY_SUFFIX}`);
  writeFileSync(`${file}.tmp`, JSON.stringify(exportState(store, runner)));
  renameSync(`${file}.tmp`, file);
  return file;
}

export interface RelayIn { files: number; findings: number; items: number; runs: number; errors: string[] }

/**
 * Here: merges every runner's file that changed since it was last read. A file that cannot be read is named and left
 * for the next round; the others are still merged.
 */
export function relayIn(store: RoleStore, now: number, folder = readRelay(store).folder): RelayIn {
  const out: RelayIn = { files: 0, findings: 0, items: 0, runs: 0, errors: [] };
  if (!folder || !existsSync(folder)) return out;
  const state = readRelay(store);
  const seen = { ...state.seen };
  for (const name of readdirSync(folder).filter((n) => n.endsWith(RELAY_SUFFIX)).sort()) {
    const file = join(folder, name);
    const at = statSync(file).mtimeMs;
    if (seen[name] === at) continue;
    try {
      const c = mergeRemote(store, JSON.parse(readFileSync(file, 'utf8')), now);
      out.files += 1; out.findings += c.findings; out.items += c.items; out.runs += c.runs;
      seen[name] = at;
    } catch (e) { out.errors.push(`${name}: ${(e as Error).message}`); }
  }
  writeRelay(store, { ...state, seen });
  return out;
}
