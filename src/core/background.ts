/**
 * One list of what runs in the background: daemon jobs, supervised processes, QA runs and scheduled jobs. The terminal and the
 * local web both read it from here, so they cannot disagree.
 */
import type { EntryView } from './protocol.ts';
import type { QaRun } from './qa/runs.ts';
import { readSchedule, writeSchedule } from './schedule/run.ts';
import { resting } from './schedule/schedule.ts';

export interface BackgroundEntry {
  /** Stable across reads: `<kind>:<name>`. */
  id: string;
  kind: 'job' | 'process' | 'schedule' | 'qa';
  name: string;
  /** The project that owns it; a scheduled job belongs to the repository. */
  owner: string;
  /** running, stopped, exited or lost for jobs and processes; `scheduled` or `stopped` (paused) for a schedule. */
  state: string;
  startedAt: number | null;
  /** When it last ran (a schedule) or its exit code (a job or process that has ended). */
  last: string | null;
  /** The command that stops it. */
  stop: string;
}

export function listBackground(entries: EntryView[], schedule: { id: string; at: string; paused?: boolean; until?: string }[], lastRun: Record<string, number>, qa: readonly QaRun[] = []): BackgroundEntry[] {
  const out: BackgroundEntry[] = [];
  for (const e of entries) {
    if (e.state === 'idle') continue;
    const kind = e.kind === 'job' ? 'job' : 'process';
    out.push({ id: `${kind}:${e.name}`, kind, name: e.name, owner: e.project, state: e.state, startedAt: e.startedAt, last: e.exitCode === null ? null : `exit ${e.exitCode}`, stop: `onecrew jobs stop ${kind}:${e.name}` });
  }
  for (const r of qa.filter((x) => x.state === 'running')) out.push({ id: `qa:${r.id}`, kind: 'qa', name: `${r.id} ${r.what}`, owner: 'qa', state: 'running', startedAt: r.startedAt, last: null, stop: `onecrew qa stop ${r.id}` });
  for (const j of schedule) {
    const ran = lastRun[j.id];
    out.push({ id: `schedule:${j.id}`, kind: 'schedule', name: j.id, owner: 'schedule', state: resting(j, new Date()) ? 'stopped' : 'scheduled', startedAt: null, last: ran ? new Date(ran).toISOString().slice(0, 16).replace('T', ' ') + 'Z' : null, stop: `onecrew jobs stop schedule:${j.id}` });
  }
  return out;
}

/** Pauses a scheduled job through the schedule file, the same change `schedule pause` makes. */
export function pauseSchedule(root: string, id: string): void {
  const file = readSchedule(root);
  if (!file.jobs.some((j) => j.id === id)) throw new Error(`no scheduled job named ${id}`);
  writeSchedule(root, { ...file, jobs: file.jobs.map((j) => (j.id === id ? { ...j, paused: true } : j)) });
}
