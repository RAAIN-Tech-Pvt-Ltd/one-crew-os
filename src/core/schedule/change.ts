/**
 * What changed in a schedule, job by job, so a change can be seen and taken back, and what a person edits in a job. The
 * log is per computer, beside the history of the runs; the jobs themselves are in the schedule file.
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { stateDir } from './check-run.ts';
import { readSchedule, writeSchedule } from './file.ts';
import type { Job } from './schedule.ts';

export interface Change { at: number; job: string; what: string; before?: Job; after?: Job }
const KEEP = 200;
const file = (root: string, home?: string): string => join(stateDir(root, home), 'changes.json');
export const changes = (root: string, home?: string): Change[] => readRecord<Change[]>(file(root, home), []);

const FIELDS: readonly [keyof Job, string][] = [
  ['title', 'name'], ['at', 'time'], ['prompt', 'task'], ['task', 'extra task'], ['repo', 'repository'], ['agent', 'agent'], ['account', 'account'], ['model', 'model'], ['mode', 'what it leaves'],
  ['budgetUsd', 'spending limit'], ['check', 'check'], ['run', 'command'], ['cases', 'cases'], ['runner', 'computer'], ['timeoutMinutes', 'time limit'], ['missed', 'missed runs'], ['quiet', 'quiet hours'], ['until', 'paused until'],
];
const show = (v: unknown): string => (v === undefined ? 'not set' : String(v).replace(/\s+/g, ' ').slice(0, 80));
/** What is different, in words a person reads; a long text is only named. */
export function differences(before: Job, after: Job): string[] {
  const out = FIELDS.filter(([k]) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).map(([k, name]) => (k === 'prompt' || k === 'task' ? `${name} changed` : `${name}: ${show(before[k])} → ${show(after[k])}`));
  if ((before.paused === true) !== (after.paused === true)) out.push(after.paused ? 'paused' : 'resumed');
  return out.length ? out : ['other settings'];
}

/** Which form of a job somebody looked at: a change is refused when it is another one by now. */
export const seenOf = (job: Job): string => createHash('sha256').update(JSON.stringify(Object.entries(job).sort(([a], [b]) => a.localeCompare(b)))).digest('hex').slice(0, 12);

/** The entries that say how the jobs went from one state to another. */
export function logged(before: readonly Job[], after: readonly Job[], now: number): Change[] {
  const was = new Map(before.map((j) => [j.id, j])), is = new Map(after.map((j) => [j.id, j])), out: Change[] = [];
  for (const id of new Set([...was.keys(), ...is.keys()])) {
    const a = was.get(id), b = is.get(id);
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    out.push({ at: now, job: id, what: !a ? 'added' : !b ? 'removed' : differences(a, b).join(', '), ...(a ? { before: a } : {}), ...(b ? { after: b } : {}) });
  }
  return out;
}
/** Notes what a command did to the jobs. */
export function noteChanges(root: string, home: string | undefined, before: readonly Job[], after: readonly Job[], now: number): void {
  const out = logged(before, after, now);
  if (out.length) writeJsonAtomic(file(root, home), [...changes(root, home), ...out].slice(-KEEP), 0o600);
}

/** The jobs with one put back as it was before its last change; doing it again brings the change back. Refused when the job was changed in another way since. */
export function takeBack(jobs: readonly Job[], all: readonly Change[], id: string): { jobs: Job[]; said: string } {
  const last = all.filter((c) => c.job === id).at(-1), now = jobs.find((j) => j.id === id);
  if (!last) throw new Error(`nothing to undo for ${id || '(no job given)'}`);
  if (JSON.stringify(now) !== JSON.stringify(last.after)) throw new Error(`${id} was changed in another way since, so it is not put back`);
  const { before } = last;
  if (!before) return { jobs: jobs.filter((j) => j.id !== id), said: `${id} is removed again.` };
  return now ? { jobs: jobs.map((j) => (j.id === id ? before : j)), said: `${id} is as it was before: ${last.what}.` } : { jobs: [...jobs, before], said: `${id} is back.` };
}
export function undo(root: string, home: string | undefined, id: string): string {
  const schedule = readSchedule(root), r = takeBack(schedule.jobs, changes(root, home), id);
  writeSchedule(root, { ...schedule, jobs: r.jobs });
  return r.said;
}
