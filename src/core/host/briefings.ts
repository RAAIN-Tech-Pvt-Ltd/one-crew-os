/**
 * Scheduled reports on a company server. Each is one person's: it reads only what that person may open, looked up again
 * at every run, and it changes nothing. The company's AI account writes it, up to a monthly amount for each person that
 * an owner sets; where the company has none, the person's own computer does, while it is connected.
 */
import { join } from 'node:path';
import type { ChatService } from '../chat/service.ts';
import { resolve } from '../company/people.ts';
import { readSettings } from '../roles/pack.ts';
import type { JobPlan } from '../schedule/book.ts';
import { reportText } from '../schedule/brief.ts';
import { logged, seenOf, takeBack, type Change } from '../schedule/change.ts';
import type { RunRecord } from '../schedule/check-run.ts';
import { dueNow, resting, validate, type Job } from '../schedule/schedule.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { readdirSync } from 'node:fs';

interface Kept { jobs: Job[]; firstSeen: Record<string, number>; lastRun: Record<string, number>; runs: RunRecord[]; changes: Change[]; spent: { month: string; usd: number } }
const NONE: Kept = { jobs: [], firstSeen: {}, lastRun: {}, runs: [], changes: [], spent: { month: '', usd: 0 } };
const MOST_JOBS = 30, KEEP_RUNS = 100, KEEP_CHANGES = 200;
/** What a run counts as when the agent does not say what it cost, so a limit always ends somewhere. */
const UNKNOWN_USD = 0.1;
export const USUAL_MONTH_USD = 5;
export const monthLimit = (root: string): number => readSettings(root).briefingLimit ?? USUAL_MONTH_USD;
const monthOf = (t: number): string => new Date(t).toISOString().slice(0, 7);

export interface BriefingOptions {
  root: string; home: string; now: () => number;
  chat: Pick<ChatService, 'report'>;
  deliver: (who: string, r: RunRecord, title: string) => Promise<unknown>;
  log?: (t: string) => void;
}

export class Briefings {
  private readonly o: BriefingOptions;
  private readonly running = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  constructor(o: BriefingOptions) { this.o = o; }

  private dir(): string { return join(this.o.home, 'briefings'); }
  private file(who: string): string { if (!/^[\w.@-]{1,64}$/.test(who)) throw new Error('not an employee id'); return join(this.dir(), `${who}.json`); }
  private load(who: string): Kept { return { ...NONE, ...readRecord<Partial<Kept>>(this.file(who), {}) }; }
  private save(who: string, k: Kept): void { writeJsonAtomic(this.file(who), k, 0o600); }
  /** Every change goes through here: checked as a schedule is, and noted so that it can be taken back. */
  private set(who: string, f: (jobs: Job[]) => Job[]): void {
    const k = this.load(who), jobs = f(k.jobs), ok = validate({ version: 1, jobs });
    if (!ok.ok) throw new Error(ok.problems.join('; '));
    if (jobs.length > MOST_JOBS) throw new Error(`one person has at most ${MOST_JOBS} scheduled reports`);
    const now = this.o.now(), firstSeen = Object.fromEntries(jobs.map((j) => [j.id, k.firstSeen[j.id] ?? now]));
    this.save(who, { ...k, jobs, firstSeen, changes: [...k.changes, ...logged(k.jobs, jobs, now)].slice(-KEEP_CHANGES) });
  }
  private one(who: string, id: string): Job { const j = this.load(who).jobs.find((x) => x.id === id); if (!j) throw new Error(`there is no report ${id}`); return j; }

  jobs(who: string): Job[] { return this.load(who).jobs; }
  lastRuns(who: string): Record<string, number> { return this.load(who).lastRun; }
  runs(who: string): RunRecord[] { return this.load(who).runs; }
  changes(who: string): Change[] { return this.load(who).changes; }
  isRunning(who: string, id: string): boolean { return this.running.has(`${who}/${id}`); }
  spent(who: string): { usd: number; limit: number } { const s = this.load(who).spent; return { usd: s.month === monthOf(this.o.now()) ? s.usd : 0, limit: monthLimit(this.o.root) }; }

  add(who: string, id: string, p: JobPlan): void {
    this.set(who, (jobs) => [...jobs, { id, check: 'briefing', title: p.title, prompt: p.task, at: p.at, budgetUsd: p.budget, ...(p.missed === 'skip' ? { missed: 'skip' as const } : {}), ...(p.made ? { made: p.made } : {}) }]);
  }
  edit(who: string, id: string, p: Partial<JobPlan>, seen?: string): void {
    const was = this.one(who, id);
    if (seen && seen !== seenOf(was)) throw new Error(`${was.title ?? id} was changed since you opened it. Look at it again, then make your change.`);
    const { missed: _missed, ...rest } = was, missed = p.missed ?? was.missed;
    this.set(who, (jobs) => jobs.map((j) => (j.id === id ? { ...rest, ...(p.title ? { title: p.title } : {}), ...(p.task ? { prompt: p.task } : {}), ...(p.at ? { at: p.at } : {}), ...(p.budget !== undefined ? { budgetUsd: p.budget } : {}), ...(p.made ? { made: p.made } : {}), ...(missed === 'skip' ? { missed: 'skip' as const } : {}) } : j)));
  }
  copy(who: string, id: string, to: string): void { const { until: _until, ...was } = this.one(who, id); this.set(who, (jobs) => [...jobs, { ...was, id: to, title: `${was.title ?? id} (copy)`.slice(0, 80), paused: true }]); }
  undo(who: string, id: string): string { const k = this.load(who), r = takeBack(k.jobs, k.changes, id); this.set(who, () => r.jobs); return r.said; }
  change(who: string, ids: readonly string[], what: 'pause' | 'resume' | 'remove', until?: string): void {
    for (const id of ids) this.one(who, id);
    this.set(who, (jobs) => (what === 'remove' ? jobs.filter((j) => !ids.includes(j.id)) : jobs.map((j) => {
      if (!ids.includes(j.id)) return j;
      const { paused: _paused, until: _until, ...on } = j;
      return what === 'pause' ? { ...on, paused: true, ...(until ? { until } : {}) } : on;
    })));
  }

  /** Writes one now. It goes on by itself; its report arrives where the person chose. */
  start(who: string, id: string): void { const j = this.one(who, id); if (this.isRunning(who, id)) throw new Error('it is being written now'); void this.write(who, j); }

  private async write(who: string, j: Job): Promise<void> {
    const key = `${who}/${j.id}`, at = this.o.now();
    if (this.running.has(key)) return;
    this.running.add(key);
    const k0 = this.load(who);
    this.save(who, { ...k0, lastRun: { ...k0.lastRun, [j.id]: at } });
    let outcome: RunRecord['outcome'] = 'found', lines: string[], usd = 0;
    try {
      if (resolve(this.o.root, who)?.employee.status !== 'active') throw new Error('this person does not work here any more');
      const s = this.spent(who);
      if (s.usd >= s.limit) throw new Error(`your reports reached $${s.limit} this month, which is the most for one person. They start again next month, or an owner raises it under Settings, Assistants`);
      const r = await this.o.chat.report(who, j.prompt ?? '');
      usd = r.own ? 0 : r.costUsd ?? UNKNOWN_USD;
      lines = reportText(r).split('\n');
      if (j.budgetUsd && usd > j.budgetUsd) lines.push('', `This run cost $${usd.toFixed(2)}, more than its limit of $${j.budgetUsd}. It is paused; resume it to go on.`);
    } catch (e) { outcome = 'failed'; lines = [(e as Error).message]; }
    const run: RunRecord = { job: j.id, startedAt: at, ms: this.o.now() - at, outcome, exitCode: null, tail: lines }, k = this.load(who), month = monthOf(at);
    this.save(who, { ...k, runs: [...k.runs, run].slice(-KEEP_RUNS), spent: { month, usd: (k.spent.month === month ? k.spent.usd : 0) + usd } });
    if (j.budgetUsd && usd > j.budgetUsd && k.jobs.some((x) => x.id === j.id)) this.change(who, [j.id], 'pause');
    this.running.delete(key);
    try { await this.o.deliver(who, run, j.title ?? j.id); } catch (e) { this.o.log?.(`${who}'s report could not be sent: ${(e as Error).message}`); }
  }

  /** Writes what is due, one after another, so one person's many reports do not hold up the chat. */
  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      let people: string[];
      try { people = readdirSync(this.dir()).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)); } catch { return; }
      for (const who of people) {
        if (resolve(this.o.root, who)?.employee.status !== 'active') continue;
        const k = this.load(who), now = new Date(this.o.now());
        for (const j of k.jobs) if (!resting(j, now) && dueNow(j, now, k.lastRun[j.id], k.firstSeen[j.id] ?? now.getTime())) await this.write(who, j);
      }
    } finally { this.busy = false; }
  }
  serve(): void { this.timer = setInterval(() => { void this.tick().catch((e: Error) => this.o.log?.(`the scheduled reports could not be written: ${e.message}`)); }, 60_000); this.timer.unref(); }
  stop(): void { clearInterval(this.timer); }
}
