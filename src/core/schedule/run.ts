/**
 * Runs scheduled jobs: the ones that are due on a tick, or one by name. A finding becomes a work-map item, or a note on
 * the item an earlier run of the same job already filed, so a recurring problem is one item, not one per night.
 */
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redact } from '../agentops/failures.ts';
import { readJson, writeJsonAtomic } from '../state.ts';
import { addItem, ensureBrief } from '../work/ops.ts';
import { safeText } from '../work/store.ts';
import type { WorkStore } from '../work/store.ts';
import { readWaiting, runAgentJob } from './agent-job.ts';
import { runCheck, stateDir, type RunDeps, type RunRecord } from './check-run.ts';
import { heldBack } from './board.ts';
import { noteRun } from './notify.ts';
import { deliveryDir, realSeams, send } from '../delivery/send.ts';
import { flush, opened, waiting } from '../delivery/router.ts';
import { ghApi } from '../roles/github.ts';
import { deliverHere, jobResult } from '../results/here.ts';
import { clockText, inQuiet, quietEnds } from './quiet.ts';
import { isDue, ownerOf, parseCadence } from './schedule.ts';
import type { Job } from './schedule.ts';
import { readSchedule } from './file.ts';

export { runCheck, stateDir, type RunDeps, type RunRecord } from './check-run.ts';

export { readSchedule, SCHEDULE_FILE, writeSchedule } from './file.ts';

interface State {
  firstSeen: Record<string, number>;
  lastRun: Record<string, number>;
}

export function history(root: string, limit = 20, home?: string): RunRecord[] {
  const path = join(stateDir(root, home), 'history.jsonl');
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean);
  return lines.slice(-limit).map((l) => JSON.parse(l) as RunRecord);
}

/** The outcome of each job's latest run on this machine. */
function lastOutcomes(dir: string): Record<string, string> {
  const path = join(dir, 'history.jsonl');
  const out: Record<string, string> = {};
  if (!existsSync(path)) return out;
  for (const l of readFileSync(path, 'utf8').split('\n')) { if (!l.trim()) continue; try { const r = JSON.parse(l) as RunRecord; out[r.job] = r.outcome; } catch { /* a half-written line */ } }
  return out;
}

/** Runs one job to its end, or to its time limit, and says how it went. Never throws for a job's own failure. */
export function runJob(job: Job, d: RunDeps): Promise<RunRecord> {
  return job.check === 'agent' ? runAgentJob(job, d) : runCheck(job, d);
}

const LABEL = (id: string) => `schedule:${id}`;

/** A finding becomes one open work item per job: filed the first time, noted on after that. QA has findings of its own in the Inbox. */
function file(job: Job, r: RunRecord, store: WorkStore): string | undefined {
  if (r.outcome === 'passed' || r.outcome === 'waiting' || job.check === 'qa' || job.workItem === false || !store.exists()) return undefined;
  const who = { session: `schedule-${job.id}`, agent: 'onecrew-schedule' };
  const open = Object.values(store.load().items).find((i) => i.labels.includes(LABEL(job.id)) && i.status !== 'done' && i.status !== 'dropped');
  const what = r.outcome === 'found' ? 'found problems' : r.outcome === 'timeout' ? 'ran out of time' : 'could not run';
  const when = new Date(r.startedAt).toISOString().slice(0, 16).replace('T', ' ');
  // The output goes into the repository, so a line that looks like a secret is left out, as everywhere in the work map.
  const clean = (l: string) => { try { return safeText(l, 300, 'an output line'); } catch { return '(a line was left out: it looked like a secret)'; } };
  const lines = r.tail.filter((l) => /\b(FAIL|fail|warn|ERROR|error)\b/.test(l)).slice(0, 12);
  const shown = (lines.length ? lines : r.tail.slice(-12)).map(clean);
  const body = [...(r.summary?.length ? ['Summary of this run:', ...r.summary.map((l) => `- ${clean(l)}`), ''] : []), `Scheduled job \`${job.id}\` ${what} at ${when} UTC (exit ${r.exitCode ?? 'none'}).`, '', '```', ...shown, '```'].join('\n');
  const item = open ?? addItem(store, who, { title: `Scheduled ${job.id}: ${what}`, labels: ['schedule', LABEL(job.id)], priority: 1 });
  const brief = ensureBrief(store, item);
  appendFileSync(brief, `\n${body}\n`);
  return item.id;
}

function lock(dir: string, now: number): (() => void) | null {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'lock');
  // A lock older than four hours belongs to a run that died; the longest job is limited to four hours.
  if (existsSync(path) && now - statSync(path).mtimeMs > 4 * 3600_000) unlinkSync(path);
  try {
    closeSync(openSync(path, 'wx'));
  } catch {
    return null;
  }
  writeFileSync(path, String(process.pid));
  return () => { try { unlinkSync(path); } catch { /* already gone */ } };
}

function record(dir: string, r: RunRecord): void {
  appendFileSync(join(dir, 'history.jsonl'), `${JSON.stringify({ ...r, tail: r.tail.map(redact) })}\n`);
  // The history keeps its last 500 runs.
  const path = join(dir, 'history.jsonl');
  const lines = readFileSync(path, 'utf8').trim().split('\n');
  if (lines.length > 600) writeFileSync(path, `${lines.slice(-500).join('\n')}\n`);
}

export interface TickResult {
  ran: RunRecord[];
  skipped: 'locked' | null;
}

/** Runs every job that is due, one after another. Safe to call as often as you like. */
export async function tick(d: RunDeps, only?: string[]): Promise<TickResult> {
  const now = (d.now ?? Date.now)();
  const dir = stateDir(d.root, d.home);
  const release = lock(dir, now);
  if (!release) return { ran: [], skipped: 'locked' };
  try {
    const schedule = readSchedule(d.root);
    const statePath = join(dir, 'state.json');
    const state = readJson<State>(statePath, { firstSeen: {}, lastRun: {} });
    for (const j of schedule.jobs) state.firstSeen[j.id] ??= now;
    writeJsonAtomic(statePath, state);
    const ran: RunRecord[] = [];
    for (const job of schedule.jobs) {
      const forced = only?.includes(job.id) ?? false;
      if (only && !forced) continue;
      // A job named for another runner is that runner's, whether or not it is due; a job naming none belongs to the default runner, if one is set.
      const owner = ownerOf(job, schedule);
      if (owner && d.runner && owner !== d.runner) continue;
      // On a shared server every person serves this schedule: a job runs only for the person it names, unless they ask for it by name.
      if (d.shared && !forced && owner !== d.runner) continue;
      // A run waiting for a limit to reset continues by itself when its time comes, and is not started a second time.
      const waits = job.check === 'agent' ? readWaiting(d)[job.id] : undefined;
      // Order and shared files: a job waits for the jobs it comes after and for the jobs that hold its files.
      const hold = waits ? undefined : heldBack(job, schedule.jobs, lastOutcomes(dir), Object.keys(readWaiting(d)));
      if (hold && (forced || isDue(parseCadence(job.at), new Date(now), state.lastRun[job.id], state.firstSeen[job.id] ?? now))) { d.out?.(`${job.id}: held back, ${hold}`); continue; }
      // Quiet hours are the person's own: nothing starts, retries or continues in them, except a run the person asks for by name.
      if (job.quiet && !(forced && !waits) && inQuiet(job.quiet, new Date(now))) {
        if (waits || forced || isDue(parseCadence(job.at), new Date(now), state.lastRun[job.id], state.firstSeen[job.id] ?? now)) d.out?.(`${job.id}: quiet hours ${job.quiet}, waits until ${clockText(quietEnds(job.quiet, new Date(now))!)}`);
        continue;
      }
      if (waits && !forced && (job.paused || now < waits.until)) continue;
      if (!waits && !forced && (job.paused || !isDue(parseCadence(job.at), new Date(now), state.lastRun[job.id], state.firstSeen[job.id] ?? now))) continue;
      d.out?.(`running ${job.id}...`);
      const r = waits ? await runAgentJob(job, d, undefined, waits) : await runJob(job, d);
      if (d.store) {
        try { r.item = file(job, r, d.store); } catch (e) { r.tail.push(`could not file a work item: ${(e as Error).message}`); }
      }
      if (d.runner) r.runner = d.runner;
      state.lastRun[job.id] = r.startedAt;
      writeJsonAtomic(statePath, state);
      record(dir, r);
      const told = noteRun(dir, job, r);
      if (told) {
        d.out?.(`notice: ${told.text}`);
        // A QA run that ended has told its own results.
        if (job.check !== 'qa' || r.outcome === 'failed' || r.outcome === 'timeout') send(d.root, { key: `job:${job.id}:${r.startedAt}`, source: job.id, kind: told.outcome === 'failed' || told.outcome === 'timeout' ? 'job-failed' : 'job-finished', severity: told.outcome === 'failed' || told.outcome === 'timeout' ? 'high' : 'info', title: told.text }, d.home ? { home: d.home } : {});
      }
      if (r.outcome !== 'waiting') for (const l of await deliverHere(d.root, jobResult(r), d.home ? { home: d.home } : {})) d.out?.(`${job.id}: ${l}`);
      ran.push(r);
      d.out?.(`${job.id}: ${r.outcome} in ${Math.round(r.ms / 1000)}s${r.item ? ` (work item ${r.item})` : ''}`);
    }
    // Messages held for quiet hours, a digest or a retry go out on the tick after they are due.
    // Replies on the issues messages opened are read first, so an answer given there closes its issue on this same tick.
    try {
      const dd = deliveryDir(d.root, d.home);
      if (opened(dd).length) { const { pullAnswers } = await import('../delivery/answers.ts'); await pullAnswers(d.root, dd, ghApi, { ...(d.home ? { home: d.home } : {}) }); }
      if (waiting(dd).length || opened(dd).length) flush(d.root, dd, realSeams(d.root, d.home), (d.now ?? Date.now)());
    } catch { /* delivery never fails the schedule */ }
    try { const { takeReplies } = await import('../messages/messages.ts'); await takeReplies({ root: d.root, ...(d.home ? { home: d.home } : {}) }); } catch { /* read again on the next tick */ }
    return { ran, skipped: null };
  } finally {
    release();
  }
}

export function lastRuns(root: string, home?: string): Record<string, number> {
  return readJson<State>(join(stateDir(root, home), 'state.json'), { firstSeen: {}, lastRun: {} }).lastRun;
}
