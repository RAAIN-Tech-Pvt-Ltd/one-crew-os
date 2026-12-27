/**
 * Scheduled jobs: what runs, when, and under which rules. Pure functions only; running, installing and the command
 * line are in the files beside this one.
 *
 * The job list is `.onecrew/schedule.json` in the repository, so a team shares it. When a job last ran is per machine
 * and lives in onecrew's data folder.
 */

/** Checks a job can run. Each is an existing onecrew command; its exit code says whether it found something. */
import { parseQuiet } from './quiet.ts';

export const CHECKS = {
  audit: { args: ['audit'], what: 'repository hygiene with evidence: secrets, dependencies, licence, CI, governance' },
  governance: { args: ['governance'], what: 'the rules, hooks and checks are still wired' },
  security: { args: ['security'], what: 'secrets, dependencies and risky patterns in the working changes' },
  checks: { args: ['standards', 'check'], what: 'the fast repository checks' },
  'checks-full': { args: ['standards', 'check', '--tier', 'full'], what: 'every repository check, with your tests and builds' },
  tests: { args: ['tests', '--all'], what: 'every test suite' },
  todos: { args: ['todos'], what: 'TODO, FIXME and HACK comments' },
  insights: { args: ['insights'], what: 'conflict markers, focused tests, unexplained suppressions, undocumented variables, hotspots, size' },
  journal: { args: ['work', 'verify'], what: 'the work journal has not been edited' },
  business: { args: ['biz', 'check'], what: 'the business files follow their writing rules' },
} as const satisfies Record<string, { args: readonly string[]; what: string }>;

export type CheckName = keyof typeof CHECKS;

export interface Job {
  /** Lowercase letters, digits and dashes. */
  id: string;
  /** One of CHECKS, `command` with `run` holding your own command line, `role` to run the role named in `role`, or `role-events` to start the roles that listen for GitHub events and move unanswered role notes up on their deadline. The two role kinds are written by `onecrew role on|off`. */
  check: CheckName | 'command' | 'agent' | 'role' | 'role-events' | 'social' | 'qa' | 'briefing';
  /** What people call it; the id when absent. */
  title?: string;
  /** For a paused job: the day it starts again by itself, `2027-01-05`. */
  until?: string;
  /** A run whose time passed while nothing ran jobs: `once` runs it when they run again, `skip` waits for the next time [once]. */
  missed?: 'once' | 'skip';
  /** The ready-made job it came from, which words that had then (`library.ts` wordsOf), and what was answered. */
  made?: { name: string; words: string; answers: Record<string, string> };
  run?: string;
  /** Role jobs: the role this job runs. */
  role?: string;
  /** QA jobs: the cases to run (`tag:smoke`, a case, `all`), or the cases of the issues new commits refer to. */
  cases?: string;
  /** The environment the cases run on; this computer's own app when absent. */
  on?: string;
  fixes?: boolean;
  /** Every open pull request whose newest commit is not tested yet. */
  pulls?: boolean;
  /** When: `hourly`, `every 30m`, `every 6h`, `daily 02:00`, `weekdays 09:00`, `weekly mon 08:00`, `monthly 1 03:00`. Local time. */
  at: string;
  /** File a work-map item when the job finds something [true]. */
  workItem?: boolean;
  /** The runner that owns this job. A runner serves only the jobs named for it and the ones with no runner; name a runner on a job when two machines serve the same repository, so one job never runs on both. */
  runner?: string;
  /** Paused jobs stay in the file and do not run. */
  paused?: boolean;
  /** Longest a run may take, in minutes [30, and 120 for a qa job]. */
  timeoutMinutes?: number;
  /** Agent jobs: which agent, and what it starts from: a check's finding or a work item, never a blank prompt. */
  agent?: string;
  fromCheck?: CheckName;
  /** Work items, comma separated: `W-3,W-4`. */
  item?: string;
  /** GitHub issue numbers to work on. */
  issues?: number[];
  /** Documents in the repository to work from: a todo list, a plan, notes. */
  files?: string[];
  /** An agent session of this repository whose conversation the job carries on, given to the agent as data. */
  session?: string;
  /** Extra context for the agent: text, or a path to a file of this repository. */
  context?: string[];
  /** The owner's own instruction for the agent. */
  prompt?: string;
  /** A check only reports: it records what it found and files a work item. An agent job is `report` (keeps nothing, says what it would change) or `propose` (opens a draft pull request) [report]. */
  mode?: 'report' | 'propose' | 'branch' | 'push';
  /** The commit the work starts from; the newest of this checkout when absent. */
  from?: string;
  /** For mode `push`: the branch to push straight to. */
  target?: string;
  /** Skip the repository checks and the commit and push hooks for this job. It is written in the change record, the commit and the pull request. Secrets, protected paths and the file limit are never skipped. */
  unchecked?: boolean;
  /** How many times the agent is asked to make failing checks pass before the job is parked; 0 turns it off. */
  fixAttempts?: number;
  /** Hours you work by hand, such as "weekdays 09:00-17:00": the job does not start, retry or continue inside them. */
  quiet?: string;
  /** When to leave a notice: always, on findings and failures (the default), on failures only, or never. */
  notify?: 'always' | 'findings' | 'failure' | 'never';
  /** Also show a desktop notification. */
  desktop?: boolean;
  /** The most the job may spend, in dollars; the job stops if the agent reports more. */
  budgetUsd?: number;
  /** Where the job works: a GitHub repository (`owner/name` or a URL) is cloned fresh for each run; a path is a local clone. Not set: this repository, as a worktree. */
  repo?: string;
  /** Other repositories the job may also change (the website, the visuals, the internal docs): GitHub names, URLs or local clones. Each is delivered as its own branch or draft pull request. */
  repos?: string[];
  /** Your own task, added to the instructions a template gives: the template says how, this says what. */
  task?: string;
  /** Jobs that must have ended well before this one runs. */
  after?: string[];
  /** Paths this job works on (`src/api/**`); a job with overlapping paths waits while another holds them. */
  touches?: string[];
  /** Defaults for every stage of the job: the account and the model. `agent` is the provider. */
  account?: string;
  model?: string;
  /** A different provider, account and model for the plan, the implementation or the review. A plan or review stage only reads. */
  routes?: Partial<Record<'plan' | 'implement' | 'review', { provider?: string; account?: string; model?: string } | { provider?: string; account?: string; model?: string }[]>>;
  /** Routes every stage falls back to, in order, when its own are at their limit: another account of the same model, or another provider. */
  fallback?: { provider?: string; account?: string; model?: string }[];
  /** A command that must pass for the work to count as done; a failure moves to a stronger model and tries again, a bounded number of times. */
  verify?: string;
  /** How much the agent decides for itself: `ask`, `guarded` or `autonomous` [guarded]. See autonomy.ts. */
  autonomy?: 'ask' | 'guarded' | 'autonomous';
  /** Let this job pass its high-risk steps without asking. Off unless set; every use is logged in the run. */
  autoApprove?: boolean;
  /** How long a step waits for a person before it is refused, in minutes [30]. */
  approvalWaitMinutes?: number;
  /** The most files a change may touch [10]. */
  maxFiles?: number;
}

export interface ScheduleFile {
  version: 1;
  jobs: Job[];
  /** The runner that runs every job naming none. Without it, every runner that serves the schedule runs those jobs. */
  defaultRunner?: string;
}

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export type Cadence =
  | { kind: 'interval'; minutes: number }
  | { kind: 'daily'; hour: number; minute: number; weekdaysOnly: boolean }
  | { kind: 'weekly'; day: number; hour: number; minute: number }
  | { kind: 'monthly'; date: number; hour: number; minute: number }
  | { kind: 'once'; at: number };

function clock(text: string | undefined, whole: string): { hour: number; minute: number } {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text ?? '');
  if (!m) throw new Error(`'${whole}': the time must be HH:MM, 00:00 to 23:59`);
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

/** Reads the `at` text. Throws with what is wrong, so a person can fix the file. */
export function parseCadence(at: string): Cadence {
  const words = at.trim().toLowerCase().split(/\s+/);
  const [first, second, third] = words;
  if (first === 'hourly' && words.length === 1) return { kind: 'interval', minutes: 60 };
  if (first === 'every' && words.length === 2) {
    const m = /^(\d+)(m|h)$/.exec(second ?? '');
    if (!m) throw new Error(`'${at}': write every 30m or every 6h`);
    const minutes = Number(m[1]) * (m[2] === 'h' ? 60 : 1);
    if (minutes < 15) throw new Error(`'${at}': the shortest interval is 15 minutes`);
    if (minutes > 24 * 60) throw new Error(`'${at}': for more than a day, use daily, weekly or monthly`);
    return { kind: 'interval', minutes };
  }
  if ((first === 'daily' || first === 'weekdays') && words.length === 2) return { kind: 'daily', ...clock(second, at), weekdaysOnly: first === 'weekdays' };
  if (first === 'weekly' && words.length === 3) {
    const day = DAYS.indexOf((second ?? '').slice(0, 3) as (typeof DAYS)[number]);
    if (day < 0) throw new Error(`'${at}': the day must be mon, tue, wed, thu, fri, sat or sun`);
    return { kind: 'weekly', day, ...clock(third, at) };
  }
  if (first === 'once' && words.length === 3) {
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(second ?? '');
    if (!day) throw new Error(`'${at}': write once 2026-12-24 09:00`);
    const time = clock(third, at);
    const when = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]), time.hour, time.minute);
    if (Number.isNaN(when.getTime()) || when.getMonth() !== Number(day[2]) - 1) throw new Error(`'${at}': that date does not exist`);
    return { kind: 'once', at: when.getTime() };
  }
  if (first === 'monthly' && words.length === 3) {
    const date = Number(second);
    if (!Number.isInteger(date) || date < 1 || date > 28) throw new Error(`'${at}': the day of the month must be 1 to 28, so every month has it`);
    return { kind: 'monthly', date, ...clock(third, at) };
  }
  throw new Error(`'${at}' is not a schedule: use hourly, every 30m, every 6h, daily 02:00, weekdays 09:00, weekly mon 08:00, monthly 1 03:00 or once 2026-12-24 09:00`);
}

/**
 * The latest moment at or before `now` when the job was meant to run, in local time. A job is due when it has not run
 * since then: a computer that slept through several runs does one run when it wakes, not one per missed time.
 */
export function lastSlot(c: Cadence, now: Date): Date {
  // A one-time job has one slot: before it there is none, after it that is the slot, and a run since then ends it.
  if (c.kind === 'once') return new Date(c.at <= now.getTime() ? c.at : 0);
  if (c.kind === 'interval') {
    // Aligned to local midnight, so "every 6h" means 00:00, 06:00, 12:00 and 18:00.
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const since = Math.floor((now.getTime() - midnight.getTime()) / 60_000);
    return new Date(midnight.getTime() + Math.floor(since / c.minutes) * c.minutes * 60_000);
  }
  for (let back = 0; back < 62; back++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, c.hour, c.minute);
    if (d > now) continue;
    if (c.kind === 'daily' && (!c.weekdaysOnly || (d.getDay() >= 1 && d.getDay() <= 5))) return d;
    if (c.kind === 'weekly' && d.getDay() === c.day) return d;
    if (c.kind === 'monthly' && d.getDate() === c.date) return d;
  }
  throw new Error('no earlier run time in the last two months');
}

/** Due when the latest slot is after both the last run and the moment the job was first seen. */
export function isDue(c: Cadence, now: Date, lastRun: number | undefined, firstSeen: number): boolean {
  const slot = lastSlot(c, now).getTime();
  return slot > (lastRun ?? 0) && slot >= firstSeen;
}

/** The next time after `now`, for listings. */
export function nextSlot(c: Cadence, now: Date): Date {
  if (c.kind === 'once') return new Date(c.at);
  let probe = new Date(now.getTime() + 60_000);
  const current = lastSlot(c, now).getTime();
  for (let i = 0; i < 24 * 62 * 4; i++) {
    if (lastSlot(c, probe).getTime() > current) return lastSlot(c, probe);
    probe = new Date(probe.getTime() + 15 * 60_000);
  }
  throw new Error('no next run time in the next two months');
}

/**
 * The same times as a cron line in UTC, for GitHub Actions. `offsetMinutes` is the local offset from UTC at export
 * (east positive). A schedule whose UTC form would need a different day of the month is refused rather than shifted.
 */
export function toCron(c: Cadence, offsetMinutes: number): string {
  if (c.kind === 'once') throw new Error('a one-time job is not exported as a recurring cron line');
  if (c.kind === 'interval') {
    if (c.minutes < 60) {
      if (60 % c.minutes !== 0) throw new Error(`every ${c.minutes}m does not divide an hour, so cron cannot express it`);
      return `*/${c.minutes} * * * *`;
    }
    const hours = c.minutes / 60;
    if (!Number.isInteger(hours) || 24 % hours !== 0) throw new Error(`every ${c.minutes / 60}h does not divide a day, so cron cannot express it`);
    // Local midnight in UTC, so the runs land on the same local hours.
    const total = ((-offsetMinutes % 1440) + 1440) % 1440;
    const minute = total % 60;
    const start = Math.floor(total / 60) % hours;
    return hours === 1 ? `${minute} * * * *` : `${minute} ${start}-23/${hours} * * *`;
  }
  const local = c.hour * 60 + c.minute;
  const utc = local - offsetMinutes;
  const shift = Math.floor(utc / 1440);
  const t = ((utc % 1440) + 1440) % 1440;
  const minute = t % 60;
  const hour = Math.floor(t / 60);
  if (c.kind === 'daily') {
    if (!c.weekdaysOnly) return `${minute} ${hour} * * *`;
    const days = [1, 2, 3, 4, 5].map((d) => (d + shift + 7) % 7).sort((a, b) => a - b);
    return `${minute} ${hour} * * ${days.join(',')}`;
  }
  if (c.kind === 'weekly') return `${minute} ${hour} * * ${(c.day + shift + 7) % 7}`;
  const date = c.date + shift;
  if (date < 1 || date > 28) throw new Error(`monthly ${c.date} at ${String(c.hour).padStart(2, '0')}:${String(c.minute).padStart(2, '0')} falls on another day in UTC; choose a later time`);
  return `${minute} ${hour} ${date} * *`;
}

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Whether a job is paused now. One paused until a day starts again on that day, in local time. */
export function resting(job: Pick<Job, 'paused' | 'until'>, now: Date): boolean {
  if (!job.paused) return false;
  const [y, m, d] = (job.until ?? '').split('-').map(Number);
  return !(y && m && d) || now < new Date(y, m - 1, d);
}
/** A run later than this counts as missed: runs start every 15 minutes at the most. */
const LATE_MS = 60 * 60_000;
/** Due, and not left out because its time passed while nothing ran jobs. */
export const dueNow = (job: Pick<Job, 'at' | 'missed'>, now: Date, lastRun: number | undefined, firstSeen: number): boolean => {
  const c = parseCadence(job.at);
  return isDue(c, now, lastRun, firstSeen) && !(job.missed === 'skip' && now.getTime() - lastSlot(c, now).getTime() > LATE_MS);
};
/** The next times it runs, for a person to check what they chose. */
export function nextTimes(at: string, now: Date, count = 3): number[] {
  const c = parseCadence(at);
  if (c.kind === 'once') return c.at > now.getTime() ? [c.at] : [];
  const out: number[] = [];
  try { for (let t = now; out.length < count;) { t = nextSlot(c, t); out.push(t.getTime()); } } catch { /* no more within two months */ }
  return out;
}

/** Checks a whole file and returns every problem, so one run of the command shows them all. */
export function validate(file: unknown): { ok: true; file: ScheduleFile } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const f = file as Partial<ScheduleFile> | null;
  if (!f || typeof f !== 'object' || f.version !== 1 || !Array.isArray(f.jobs)) {
    return { ok: false, problems: ['the file must be {"version": 1, "jobs": [...]}'] };
  }
  if (f.defaultRunner !== undefined && !(typeof f.defaultRunner === 'string' && ID.test(f.defaultRunner))) problems.push('defaultRunner must be lowercase letters, digits and dashes');
  const seen = new Set<string>();
  f.jobs.forEach((j, n) => {
    const where = `job ${n + 1}${j && typeof j.id === 'string' ? ` (${j.id})` : ''}`;
    if (!j || typeof j !== 'object') { problems.push(`${where}: not an object`); return; }
    if (!ID.test(j.id ?? '')) problems.push(`${where}: id must be lowercase letters, digits and dashes`);
    else if (seen.has(j.id)) problems.push(`${where}: the id is used twice`);
    seen.add(j.id);
    if (j.check === 'agent') {
      if (typeof j.agent !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(j.agent)) problems.push(`${where}: an agent job needs "agent": "<name>"`);
      if (j.session !== undefined && !/^[A-Za-z0-9._-]{1,60}$/.test(String(j.session))) problems.push(`${where}: session is the id of an agent session`);
      if (j.context !== undefined && !(Array.isArray(j.context) && j.context.every((c) => typeof c === 'string' && c.length > 0 && c.length <= 4000))) problems.push(`${where}: context is a list of texts or file paths, each up to 4000 characters`);
      if (!j.fromCheck && !j.item && !j.issues?.length && !j.files?.length && !j.prompt && !j.session) problems.push(`${where}: an agent job needs something to work from: "fromCheck", "item", "issues", "files" or "prompt"`);
      if (j.item !== undefined && !/^[A-Za-z0-9-]+(,[A-Za-z0-9-]+)*$/.test(j.item)) problems.push(`${where}: item is one or more work item ids, comma separated`);
      if (j.issues !== undefined && !(Array.isArray(j.issues) && j.issues.length <= 20 && j.issues.every((n) => Number.isInteger(n) && n > 0))) problems.push(`${where}: issues is up to 20 issue numbers`);
      if (j.files !== undefined && !(Array.isArray(j.files) && j.files.length <= 20 && j.files.every((f) => typeof f === 'string' && f.length > 0 && f.length < 300))) problems.push(`${where}: files is up to 20 paths in the repository`);
      if (j.prompt !== undefined && !(typeof j.prompt === 'string' && j.prompt.trim().length > 0 && j.prompt.length <= 4000)) problems.push(`${where}: prompt is 1 to 4000 characters`);
      if (j.fromCheck && !(j.fromCheck in CHECKS)) problems.push(`${where}: fromCheck must be one of ${Object.keys(CHECKS).join(', ')}`);
      if (typeof j.budgetUsd !== 'number' || !(j.budgetUsd >= 0)) problems.push(`${where}: an agent job needs "budgetUsd", the most it may spend (0 for no limit)`);
      if (j.from !== undefined && !(typeof j.from === 'string' && /^[0-9a-f]{40}$/.test(j.from))) problems.push(`${where}: from is a whole commit id`);
      if (j.mode !== undefined && !['report', 'propose', 'branch', 'push'].includes(j.mode)) problems.push(`${where}: mode is report, propose, branch or push`);
      if (j.mode === 'push' && !(typeof j.target === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,100}$/.test(j.target) && !j.target.includes('..'))) problems.push(`${where}: mode push needs "target", the branch to push to`);
      if (j.mode !== 'push' && j.target !== undefined) problems.push(`${where}: target is only for mode push`);
      if (j.notify !== undefined && !['always', 'findings', 'failure', 'never'].includes(String(j.notify))) problems.push(`${where}: notify is always, findings, failure or never`);
      if (j.desktop !== undefined && typeof j.desktop !== 'boolean') problems.push(`${where}: desktop is true or false`);
      if (j.quiet !== undefined) { try { parseQuiet(String(j.quiet)); } catch (e) { problems.push(`${where}: ${(e as Error).message}`); } }
      if (j.fixAttempts !== undefined && !(Number.isInteger(j.fixAttempts) && j.fixAttempts >= 0 && j.fixAttempts <= 5)) problems.push(`${where}: fixAttempts is a whole number from 0 to 5`);
      if (j.unchecked !== undefined && typeof j.unchecked !== 'boolean') problems.push(`${where}: unchecked is true or false`);
      if (j.maxFiles !== undefined && !(Number.isInteger(j.maxFiles) && j.maxFiles >= 0 && j.maxFiles <= 500)) problems.push(`${where}: maxFiles must be 0 (no limit) to 500`);
      for (const [k, v] of [['account', j.account], ['model', j.model]] as const) if (v !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,60}$/.test(v)) problems.push(`${where}: ${k} is a short name`);
      if (j.routes !== undefined) for (const [stage, r] of Object.entries(j.routes)) if (!['plan', 'implement', 'review'].includes(stage) || typeof r !== 'object' || r === null || (Array.isArray(r) && (r.length === 0 || r.length > 10))) problems.push(`${where}: routes name plan, implement or review, each with provider, account and model, or a list of them to try in order`);
      if (j.fallback !== undefined && !(Array.isArray(j.fallback) && j.fallback.length <= 10 && j.fallback.every((r) => typeof r === 'object' && r !== null))) problems.push(`${where}: fallback is up to 10 routes`);
      if (j.after !== undefined && !(Array.isArray(j.after) && j.after.length <= 20 && j.after.every((x) => typeof x === 'string' && ID.test(x) && x !== j.id))) problems.push(`${where}: after is up to 20 other job ids`);
      if (j.repo !== undefined && !(typeof j.repo === 'string' && j.repo.trim().length > 0 && j.repo.length < 300 && !/\s/.test(j.repo))) problems.push(`${where}: repo is a GitHub name (owner/name), a git URL or the path of a local clone`);
      if (j.repos !== undefined && !(Array.isArray(j.repos) && j.repos.length <= 10 && j.repos.every((x) => typeof x === 'string' && x.trim().length > 0 && x.length < 300 && !/\s/.test(x)))) problems.push(`${where}: repos is up to 10 GitHub names, git URLs or local clones`);
      if (j.task !== undefined && !(typeof j.task === 'string' && j.task.trim().length > 0 && j.task.length <= 4000)) problems.push(`${where}: task is 1 to 4000 characters`);
      if (j.touches !== undefined && !(Array.isArray(j.touches) && j.touches.length <= 50 && j.touches.every((x) => typeof x === 'string' && x.length > 0 && x.length < 300 && !x.includes('..')))) problems.push(`${where}: touches is up to 50 paths or patterns in the repository`);
      if (j.verify !== undefined && !(typeof j.verify === 'string' && j.verify.trim().length > 0 && j.verify.length < 500)) problems.push(`${where}: verify is the command that must pass`);
      if (j.autonomy !== undefined && !['ask', 'guarded', 'autonomous'].includes(j.autonomy)) problems.push(`${where}: autonomy is ask, guarded or autonomous`);
      if (j.autoApprove !== undefined && typeof j.autoApprove !== 'boolean') problems.push(`${where}: autoApprove is true or false`);
      if (j.approvalWaitMinutes !== undefined && !(Number.isInteger(j.approvalWaitMinutes) && j.approvalWaitMinutes >= 1 && j.approvalWaitMinutes <= 1440)) problems.push(`${where}: approvalWaitMinutes must be 1 to 1440`);
    } else if (j.check === 'command') {
      if (typeof j.run !== 'string' || !j.run.trim()) problems.push(`${where}: a command job needs "run": "<your command>"`);
    } else if (j.check === 'role') {
      if (typeof j.role !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(j.role)) problems.push(`${where}: a role job needs "role": "<name>"`);
    } else if (j.check === 'qa') {
      if (j.pulls === true ? j.cases !== undefined || j.fixes !== undefined : (typeof j.cases === 'string' && /^[\w:./#-]+( [\w:./#-]+)*$/.test(j.cases) && !/(^| )-/.test(j.cases)) === (j.fixes === true)) problems.push(`${where}: a qa job needs "cases", such as "tag:smoke", or "fixes": true, or "pulls": true`);
      if (j.on !== undefined && !(typeof j.on === 'string' && /^[a-z0-9][a-z0-9-]{0,30}$/.test(j.on))) problems.push(`${where}: on is the name of an environment, such as staging`);
    } else if (j.check !== 'role-events' && j.check !== 'social' && j.check !== 'briefing' && !(j.check in CHECKS)) {
      problems.push(`${where}: check must be one of ${[...Object.keys(CHECKS), 'command'].join(', ')}`);
    }
    if (j.check === 'briefing') {
      if (!(typeof j.prompt === 'string' && j.prompt.trim().length > 0 && j.prompt.length <= 8000)) problems.push(`${where}: a briefing needs "prompt", what the report is about, up to 8000 characters`);
      if (j.budgetUsd !== undefined && !(typeof j.budgetUsd === 'number' && j.budgetUsd >= 0)) problems.push(`${where}: budgetUsd is an amount`);
    }
    if (j.title !== undefined && !(typeof j.title === 'string' && j.title.trim().length > 0 && j.title.length <= 80 && !/[\r\n]/.test(j.title))) problems.push(`${where}: title is 1 to 80 characters on one line`);
    if (j.until !== undefined && !(typeof j.until === 'string' && DAY.test(j.until) && !Number.isNaN(Date.parse(j.until)))) problems.push(`${where}: until is a day, such as 2027-01-05`);
    if (j.missed !== undefined && !['once', 'skip'].includes(String(j.missed))) problems.push(`${where}: missed is once or skip`);
    if (j.made !== undefined && !(typeof j.made === 'object' && j.made !== null && ID.test(String(j.made.name)) && typeof j.made.answers === 'object' && j.made.answers !== null)) problems.push(`${where}: made is not a record of a ready-made job`);
    if (j.check !== 'agent' && j.mode !== undefined && j.mode !== 'report') {
      problems.push(`${where}: mode can only be "report" for a check; only an agent job can propose`);
    }
    if (j.runner !== undefined && !ID.test(j.runner)) problems.push(`${where}: runner must be lowercase letters, digits and dashes`);
    try { parseCadence(j.at ?? ''); } catch (e) { problems.push(`${where}: ${(e as Error).message}`); }
    if (j.timeoutMinutes !== undefined && !(Number.isInteger(j.timeoutMinutes) && j.timeoutMinutes >= 1 && j.timeoutMinutes <= 240)) {
      problems.push(`${where}: timeoutMinutes must be 1 to 240`);
    }
  });
  return problems.length ? { ok: false, problems } : { ok: true, file: f as ScheduleFile };
}

/** The runner a job belongs to: its own, else the schedule's default. None means every runner that serves the schedule runs it. */
export const ownerOf = (job: Job, file: Pick<ScheduleFile, 'defaultRunner'>): string | undefined => job.runner ?? file.defaultRunner;

/**
 * On a shared server every person's onecrew serves the same schedule, because it lives in the repository. A job
 * then runs only for the person whose runner it names: one naming no runner, or the server's bare host name, which every
 * person shares, runs for nobody. Each problem says which jobs and the command that gives them to `runner`.
 */
export function sharedServerProblems(file: Pick<ScheduleFile, 'jobs' | 'defaultRunner'>, runner: string, host: string): string[] {
  const live = file.jobs.filter((j) => !resting(j, new Date()));
  const out: string[] = [];
  const none = live.filter((j) => !ownerOf(j, file)).map((j) => j.id);
  if (none.length) out.push(`${none.join(', ')} ${none.length === 1 ? 'names' : 'name'} no runner, so on this shared server ${none.length === 1 ? 'it runs' : 'they run'} for nobody: onecrew schedule default-runner ${runner} runs every unassigned job as you`);
  if (file.defaultRunner === host) out.push(`the default runner is ${host}, the server's own name, which every person here shares, so the jobs that name no runner run for nobody: onecrew schedule default-runner ${runner}`);
  const bare = live.filter((j) => j.runner === host).map((j) => j.id);
  for (const id of bare) out.push(`${id} is assigned to ${host}, the server's own name, which every person here shares, so it runs for nobody: onecrew schedule edit ${id} --runner ${runner}`);
  return out;
}

/**
 * What a valid schedule may still get wrong. Once any job names a runner, the schedule is served by more than one
 * machine, and a job naming none would run on each of them: twice the issues, twice the spend.
 */
export function scheduleWarnings(file: ScheduleFile): string[] {
  if (file.defaultRunner) return [];
  const unassigned = file.jobs.filter((j) => !j.runner && !resting(j, new Date())).map((j) => j.id);
  const named = [...new Set(file.jobs.map((j) => j.runner).filter((r): r is string => !!r))];
  if (!unassigned.length || !named.length) return [];
  return [`${unassigned.length === 1 ? 'Job' : 'Jobs'} ${unassigned.join(', ')} ${unassigned.length === 1 ? 'names' : 'name'} no runner, while other jobs name ${named.join(', ')}, so every runner that serves this schedule runs ${unassigned.length === 1 ? 'it' : 'them'}. Choose the one that does: onecrew schedule default-runner <name>`];
}

/** The argument list a job runs: a onecrew command, or your own command line run by the shell. */
export function commandFor(job: Job): { onecrew: string[] } | { shell: string } {
  if (job.check === 'agent') throw new Error(`${job.id} is an agent job; it is run by runAgentJob`);
  if (job.check === 'briefing') return { onecrew: ['schedule', 'brief', job.id] };
  if (job.check === 'role') return { onecrew: ['role', 'run', job.role ?? '', '--trigger', 'schedule'] };
  if (job.check === 'role-events') return { onecrew: ['role', 'watch'] };
  if (job.check === 'qa') return { onecrew: job.pulls ? ['qa', 'pr', '--open', '--post', ...(job.on ? ['--on', job.on] : [])] : job.fixes ? ['qa', 'verify', '--post'] : ['qa', 'run', ...job.cases!.split(' '), ...(job.on ? ['--on', job.on] : [])] };
  if (job.check === 'social') return { onecrew: ['social', 'tick'] };
  return job.check === 'command' ? { shell: job.run ?? '' } : { onecrew: [...CHECKS[job.check].args] };
}
