/** The data endpoint the web reads: the run list, or one run with the events after a number. The verification state
 * is computed, not stored, so every surface reads the same answer. */
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { patchFor, type ChangeSet } from '../changes.ts';
import { isFinal, RunStore, type RunRecord } from './store.ts';
import { verificationOf, type Verification } from './verification.ts';

/** The run's events after a number, and whether the run has ended with nothing left to send. */
export function runsStream(store: RunStore): (q: URLSearchParams, after: number) => { items: { seq: number }[]; done: boolean } {
  return (q, after) => {
    const id = q.get('id');
    const run = id ? store.get(id) : undefined;
    if (!id || !run) throw new Error(`no run ${id ?? ''}`.trim());
    const items = store.events(id, after);
    return { items, done: isFinal(run.state) && !items.length };
  };
}

export function runsEndpoint(store: RunStore): (q: URLSearchParams) => unknown {
  return (q) => {
    const id = q.get('id');
    if (!id) {
      const all = store.list();
      return { summary: runsSummary(all), runs: filterRuns(all, q.get('state') ?? '', q.get('q') ?? '').map(runWithVerification) };
    }
    const run = store.get(id);
    if (!run) throw new Error(`no run ${id}`);
    const file = q.get('file');
    if (file) return { run: id, file, diff: runDiff(store, id, file) };
    return { run: runWithVerification(run), events: store.events(id, Number(q.get('after')) || 0) };
  };
}

/** One file's diff from the run's recorded change set, as `runs changes <id> --file` prints it; null when that file is not in it. */
function runDiff(store: RunStore, id: string, file: string): string | null {
  if (basename(id) !== id || id.startsWith('.')) throw new Error(`no run ${id}`);
  let set: ChangeSet;
  try { set = JSON.parse(readFileSync(join(store.dir, id, 'changes.json'), 'utf8')) as ChangeSet; } catch { throw new Error(`run ${id} recorded no changes`); }
  return patchFor(set, file) ?? null;
}

/** One record with its derived verification state, so no client computes it a second way. */
function runWithVerification(r: RunRecord): RunRecord & { verification: Verification } {
  return { ...r, verification: verificationOf(r) };
}

export const RUN_GROUPS = ['active', 'approval', 'blocked', 'completed', 'failed'] as const;
export type RunGroup = (typeof RUN_GROUPS)[number];

/** The dashboard group a run belongs to: waiting for a person, stopped on a refusal or a dead process, or still going. */
export function groupOf(r: RunRecord): RunGroup {
  if (r.state === 'WAITING_FOR_APPROVAL') return 'approval';
  if (r.state === 'BLOCKED') return 'blocked';
  if (r.state === 'COMPLETED') return 'completed';
  if (r.state === 'FAILED' || r.state === 'CANCELLED') return 'failed';
  return 'active';
}

/** How many runs are in each group, over every run whatever filter the list has. */
export function runsSummary(runs: readonly RunRecord[]): Record<RunGroup, number> {
  const out: Record<RunGroup, number> = { active: 0, approval: 0, blocked: 0, completed: 0, failed: 0 };
  for (const r of runs) out[groupOf(r)] += 1;
  return out;
}

/** The runs in one group, whose id, request, provider, account or activity holds the words typed; an unknown group is an error, not an empty list. */
export function filterRuns(runs: readonly RunRecord[], group: string, text: string): RunRecord[] {
  if (group && !(RUN_GROUPS as readonly string[]).includes(group)) throw new Error(`unknown state "${group}"; use one of ${RUN_GROUPS.join(', ')}`);
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return runs.filter((r) => (!group || groupOf(r) === group)
    && words.every((w) => `${r.id} ${r.request} ${r.provider} ${r.account} ${r.activity}`.toLowerCase().includes(w)));
}
