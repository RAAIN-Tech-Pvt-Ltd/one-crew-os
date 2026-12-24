/**
 * The board the jobs of one repository share, so they stay on the same page:
 *
 *   order      `after: ["lint-fix"]` runs a job only once those jobs' last runs ended well
 *   claims     `touches: ["src/api/**"]` keeps two jobs off the same files: a job whose files are held by another job
 *              that is running or waiting for a reset is held back until that one finishes
 *   decisions  what each finished job did and decided is written here and given to the next job as data, so a job
 *              does not undo or contradict the work of another
 *
 * The board is local to the machine that runs the jobs, like the rest of the schedule's state.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redact } from '../agentops/failures.ts';
import type { Job } from './schedule.ts';

export interface Entry { at: number; job: string; outcome: string; lines: string[]; files: string[] }

const BOARD = 'board.jsonl';
const KEEP = 200;
const WEEK = 7 * 24 * 3_600_000;

const file = (stateDir: string): string => join(stateDir, BOARD);

export function noteDecision(stateDir: string, e: Entry): void {
  mkdirSync(stateDir, { recursive: true });
  const clean: Entry = { ...e, lines: e.lines.map((l) => redact(l).slice(0, 600)).slice(0, 12) };
  appendFileSync(file(stateDir), `${JSON.stringify(clean)}\n`, 'utf8');
  const all = readEntries(stateDir);
  if (all.length > KEEP * 1.5) writeFileSync(file(stateDir), all.slice(-KEEP).map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8');
}

export function readEntries(stateDir: string): Entry[] {
  if (!existsSync(file(stateDir))) return [];
  const out: Entry[] = [];
  for (const line of readFileSync(file(stateDir), 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as Entry); } catch { /* a line half written by a crash is skipped; the next write carries on */ }
  }
  return out;
}

/** What other jobs did lately, as the data block a job reads before it starts. */
export function othersFor(stateDir: string, job: string, now: number, max = 8): string {
  const recent = readEntries(stateDir).filter((e) => e.job !== job && now - e.at < WEEK && e.outcome !== 'passed').slice(-max);
  if (!recent.length) return '';
  return recent.map((e) => `Job ${e.job} (${new Date(e.at).toISOString().slice(0, 16).replace('T', ' ')} UTC, ${e.outcome})${e.files.length ? ` changed ${e.files.slice(0, 12).join(', ')}` : ''}:\n${e.lines.join('\n')}`).join('\n\n');
}

/** The part of a path pattern before its first wildcard, as a folder. Two patterns that share a folder may share files. */
const stem = (p: string): string => {
  const norm = p.replace(/\\/g, '/').replace(/^\.\//, '');
  const i = norm.search(/[*?[{]/);
  const head = i < 0 ? norm : norm.slice(0, i);
  return i < 0 ? norm : head.endsWith('/') ? head : head.slice(0, head.lastIndexOf('/') + 1);
};

export function overlaps(a: string, b: string): boolean {
  const x = stem(a);
  const y = stem(b);
  if (!x || !y) return true;
  const within = (s: string, t: string): boolean => s === t || (t.endsWith('/') ? s.startsWith(t) : s.startsWith(`${t}/`));
  return within(x, y) || within(y, x);
}

/** Why a job must wait this round, or undefined. `last` is the last outcome of each job; `active` the jobs running or waiting now. */
export function heldBack(job: Job, jobs: readonly Job[], last: Readonly<Record<string, string | undefined>>, active: readonly string[]): string | undefined {
  for (const dep of job.after ?? []) {
    const o = last[dep];
    if (active.includes(dep)) return `waiting for ${dep}, which is still running or waiting for a reset`;
    if (o === undefined) return `waiting for ${dep}, which has not run yet`;
    if (o !== 'passed' && o !== 'found') return `waiting for ${dep}, whose last run ${o === 'failed' || o === 'timeout' ? 'failed' : o}`;
  }
  const mine = job.touches ?? [];
  if (mine.length) {
    for (const other of jobs) {
      if (other.id === job.id || !active.includes(other.id)) continue;
      const theirs = other.touches ?? [];
      const clash = mine.find((m) => theirs.some((t) => overlaps(m, t)));
      if (clash) return `${other.id} holds ${clash}`;
    }
  }
  return undefined;
}

/** Other jobs that changed any of these exact files lately, so a direct push over their work can be held to a branch. */
export function recentClash(stateDir: string, job: string, files: readonly string[], now: number): string | undefined {
  for (const e of readEntries(stateDir).reverse()) {
    if (e.job === job || now - e.at > 24 * 3_600_000 || e.outcome !== 'found') continue;
    const shared = e.files.filter((f) => files.includes(f));
    if (shared.length) return `${e.job} changed ${shared.slice(0, 5).join(', ')}`;
  }
  return undefined;
}
