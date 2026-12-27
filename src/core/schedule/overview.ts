/**
 * What the Work tab shows about automations, read from the same files the schedule uses: each job with where it
 * stands, the latest runs, and the templates. Pure over the files; the deck draws it and the commands change it.
 */
import type { LicenseCheck } from '../modules/license.ts';
import { roleName } from '../roles/names.ts';
import { readWaiting } from './agent-job.ts';
import { heldBack } from './board.ts';
import { clockText, inQuiet, quietEnds } from './quiet.ts';
import { onPlatform, platformCap } from './caps.ts';
import { history, readSchedule, stateDir, type RunRecord } from './run.ts';
import { unread } from './notify.ts';
import { open, readDryRun } from './dryrun.ts';
import { CHECKS, resting, nextSlot, parseCadence, type Job } from './schedule.ts';
import { describeSources } from './sources.ts';
import { listTemplates, type Found } from './templates.ts';

export type JobState = 'running' | 'waiting' | 'held' | 'paused' | 'failed' | 'ok' | 'new';

export interface JobLine {
  id: string;
  /** What people call it. */
  title: string;
  kind: 'agent' | 'check' | 'command' | 'briefing';
  /** What it does, in a few words a person reads. */
  what: string;
  /** Where it runs: this computer, a named runner, or our platform. */
  where: string;
  /** How far it goes: report, draft pull request, branch, push. */
  delivers: string;
  state: JobState;
  /** One line on where it stands now. */
  status: string;
  next: string;
  /** When it runs, as the schedule says it, and the next time in milliseconds. */
  at: string;
  nextAt?: number;
  paused: boolean;
}

/** The few numbers the brand bar and Home show about automations. */
export interface JobsKpi { total: number; working: number; waiting: number; failed: number; held: number; paused: number; notices?: number }

export function kpiOf(o: Pick<Overview, 'jobs' | 'notices'>): JobsKpi {
  const n = (s: JobState): number => o.jobs.filter((j) => j.state === s).length;
  return { total: o.jobs.length, working: n('running'), waiting: n('waiting'), failed: n('failed'), held: n('held'), paused: n('paused'), ...(o.notices ? { notices: o.notices } : {}) };
}

/** One short phrase for the brand bar; "none yet" when there are no jobs, so the place is always there. */
export function kpiText(k: JobsKpi | undefined, short = false): string {
  if (!k) return '';
  if (!k.total) return short ? 'no jobs' : 'jobs: none yet';
  return short ? `jobs ${k.total} · ${k.working + k.waiting} on · ${k.failed} failed` : `jobs: ${k.total}   ${k.working} working   ${k.waiting} waiting   ${k.failed} failed`;
}

/** Automations running, waiting for a limit and finished, with the next reset, and the platform's count against its cap. */
export function automationSummary(o: Pick<Overview, 'jobs' | 'platform'>): { text: string; state: JobState | 'heading' }[] {
  if (!o.jobs.length) return [];
  const groups: [string, JobState[]][] = [['running', ['running']], ['waiting for a reset', ['waiting']], ['finished', ['ok', 'failed']]];
  const rows: { text: string; state: JobState | 'heading' }[] = [{ text: 'Automations', state: 'heading' }];
  for (const [label, states] of groups) {
    const jobs = o.jobs.filter((j) => states.includes(j.state));
    rows.push({ text: ` ${label}: ${jobs.length || 'none'}`, state: 'heading' });
    for (const j of jobs) rows.push({ text: `   ${j.id.padEnd(20)} ${j.status}  (next: ${j.next})`, state: j.state });
  }
  if (o.platform.used) rows.push({ text: ` on our platform: ${o.platform.used} of ${o.platform.cap}`, state: 'heading' });
  return rows;
}

export interface Overview {
  /** Notices not yet read. */
  notices?: number;
  jobs: JobLine[];
  runs: RunRecord[];
  templates: Found[];
  platform: { used: number; cap: number };
}

const DELIVERS: Record<string, string> = { report: 'reports only', propose: 'draft pull request', branch: 'pushes a branch', push: 'pushes to a branch' };

const ago = (ms: number): string => {
  const m = Math.round(ms / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const at = (t: number): string => new Date(t).toISOString().slice(5, 16).replace('T', ' ');

export function overview(root: string, home: string | undefined, now: number, license?: LicenseCheck): Overview {
  const schedule = readSchedule(root);
  const all = history(root, 500, home);
  const last: Record<string, RunRecord> = {};
  for (const r of all) last[r.job] = r;
  const waiting = readWaiting({ root, ...(home ? { home } : {}), onecrew: [], store: null });
  const lastOutcome = Object.fromEntries(Object.entries(last).map(([k, v]) => [k, v.outcome]));

  const line = (j: Job): JobLine => {
    const w = waiting[j.id];
    const l = last[j.id];
    const hold = heldBack(j, schedule.jobs, lastOutcome, Object.keys(waiting));
    let st: JobState = 'new';
    let status = 'has not run yet';
    if (resting(j, new Date(now))) { st = 'paused'; status = j.until ? `paused until ${j.until}` : 'paused'; }
    else if (w?.running) { st = 'running'; status = 'working now'; }
    else if (w) { st = 'waiting'; status = `waiting for a limit to reset, continues ${at(w.until)} UTC`; }
    else if (j.quiet && inQuiet(j.quiet, new Date(now))) { st = 'held'; status = `quiet hours ${j.quiet}: starts again at ${clockText(quietEnds(j.quiet, new Date(now))!)}`; }
    else if (j.check === 'agent' && open(readDryRun({ root, ...(home ? { home } : {}) }, j.id)).length) { st = 'held'; status = `${open(readDryRun({ root, ...(home ? { home } : {}) }, j.id)).length} decision(s) for you before it runs without stopping: schedule decisions ${j.id}`; }
    else if (hold) { st = 'held'; status = `held back: ${hold}`; }
    else if (l) { st = l.outcome === 'failed' || l.outcome === 'timeout' ? 'failed' : 'ok'; status = `${l.outcome === 'passed' ? 'nothing to do' : l.outcome} ${ago(now - l.startedAt)}`; }
    const nextAt = nextSlot(parseCadence(j.at), new Date(now)).getTime();
    return {
      id: j.id, title: j.title ?? j.id,
      kind: j.check === 'briefing' ? 'briefing' : j.check === 'agent' ? 'agent' : j.check === 'command' ? 'command' : 'check',
      what: j.check === 'agent' ? `agent ${j.agent === 'any' ? '(any provider)' : j.agent}: ${describeSources(j)}` : j.check === 'briefing' ? 'writes a report from what you may read' : j.check === 'command' ? `runs ${j.run}` : j.check === 'role' ? `the ${roleName(j.role ?? '')} assistant looks at what it reads` : j.check === 'role-events' ? 'starts the assistants that listen for GitHub events, and passes on notes nobody answered' : j.check === 'qa' ? (j.fixes ? 'runs the QA cases of issues that new commits refer to' : `runs the QA cases ${j.cases}`) : j.check === 'social' ? 'drafts, sends for approval and publishes company posts' : CHECKS[j.check].what,
      where: j.runner ?? 'this computer',
      delivers: j.check === 'agent' ? (DELIVERS[j.mode ?? 'report'] ?? '') : j.check === 'briefing' ? 'a report, no changes' : j.check === 'qa' ? 'results in the Inbox' : j.check === 'role' || j.check === 'role-events' ? 'findings in the Inbox' : j.check === 'social' ? 'each post waits for your approval' : j.workItem === false ? 'findings in its history' : 'findings in the work map',
      at: j.at, ...(resting(j, new Date(now)) || w ? {} : { nextAt }),
      state: st,
      status,
      next: resting(j, new Date(now)) ? (j.until ? `starts again ${j.until}` : 'not scheduled') : w ? 'when the limit resets' : at(nextAt),
      paused: resting(j, new Date(now)),
    };
  };

  return {
    notices: unread(stateDir(root, home)),
    jobs: schedule.jobs.map(line),
    runs: all.slice(-30).reverse(),
    templates: listTemplates(root, home),
    platform: { used: onPlatform(schedule.jobs).length, cap: platformCap(license) },
  };
}
