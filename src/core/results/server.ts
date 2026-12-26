/**
 * Results on a company server. What a person's own job left is theirs alone: it goes to their own reports, which only
 * they read, and to the places they chose. Those who may read the assistants' reports can also have them sent on.
 */
import { join } from 'node:path';
import { employees, resolve, type Resolved } from '../company/people.ts';
import { placesFor, preferences, savePreferences } from '../company/preferences.ts';
import type { Item } from '../roles/store.ts';
import type { RunRecord } from '../schedule/check-run.ts';
import { readRecord, writeJsonAtomic } from '../state.ts';
import { jobResult, roleResult } from './here.ts';
import { companyHands, handOver, type Desk, type Result } from './places.ts';

export interface Report { id: string; from: string; title: string; lines: string[]; at: number; read?: boolean }
const KEEP = 200;
const file = (home: string, who: string): string => { if (!/^[\w.@-]{1,64}$/.test(who)) throw new Error('not an employee id'); return join(home, 'people-reports', `${who}.json`); };
export const reports = (home: string, who: string): Report[] => readRecord<Report[]>(file(home, who), []);
export function addReport(home: string, who: string, r: Omit<Report, 'id'>): Report {
  const all = reports(home, who), next: Report = { id: `R-${1 + Math.max(0, ...all.map((x) => Number(x.id.slice(2))))}`, ...r };
  writeJsonAtomic(file(home, who), [...all, next].slice(-KEEP), 0o600);
  return next;
}
export function readReport(home: string, who: string, id: string, read = true): void {
  const all = reports(home, who);
  if (!all.some((r) => r.id === id)) throw new Error(`there is no report ${id}`);
  writeJsonAtomic(file(home, who), all.map((r) => (r.id === id ? { ...r, read } : r)), 0o600);
}

export interface ResultsOptions {
  root: string; home: string; now: () => number;
  /** The people with jobs here, and what their jobs did. */
  members: () => string[]; history: (who: string) => Promise<RunRecord[]>;
  /** The assistants' items, and who may read them. */
  items: () => { items: Item[]; titles: Record<string, string> }; mayRead: (p: Resolved) => boolean;
  issue: (p: Resolved, repo: string, title: string, body: string) => Promise<string>;
  log?: (t: string) => void; desk?: Partial<Desk>;
}

export class Results {
  private readonly o: ResultsOptions;
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  constructor(o: ResultsOptions) { this.o = o; }

  async send(p: Resolved, r: Result, to = placesFor(preferences(this.o.home, p.employee.id), r.of)): Promise<string[]> {
    const { root, home } = this.o, who = p.employee.id;
    if (!to) return [];
    return handOver(to, r, {
      ...companyHands({ root, home, who, ...this.o.desk }), issue: (repo, title, body) => this.o.issue(p, repo, title, body),
      inbox: (title, lines) => { if (r.of.startsWith('job:') || lines.some((l) => l.startsWith('Not delivered'))) addReport(home, who, { from: r.of, title, lines, at: r.at }); },
    });
  }

  /** Takes over what is new since the last look. The first look only notes the time, so old results are not sent again. */
  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const jobs = new Set(this.o.members());
      for (const e of employees(this.o.root).filter((x) => x.status === 'active')) {
        const had = preferences(this.o.home, e.id), roles = Object.keys(had.results ?? {}).filter((k) => k.startsWith('role:'));
        if (!jobs.has(e.id) && !roles.length) continue;
        const p = resolve(this.o.root, e.id);
        if (!p) continue;
        const start = had.seen?.start;
        if (start === undefined) { this.seen(e.id, 'start', this.o.now()); continue; }
        const got: Result[] = [];
        if (jobs.has(e.id)) try {
          const runs = (await this.o.history(e.id)).filter((r) => r.outcome !== 'waiting').map(jobResult);
          got.push(...runs.filter((r) => r.at > (had.seen?.[r.of] ?? start)));
        } catch (x) { this.o.log?.(`${e.id}'s job results could not be read: ${(x as Error).message.split('\n')[0]}`); }
        if (roles.length && this.o.mayRead(p)) {
          const { items, titles } = this.o.items();
          for (const k of roles) { const name = k.slice(5), r = roleResult(name, titles[name] ?? name, items, had.seen?.[k] ?? start); if (r) got.push(r); }
        }
        for (const r of got.sort((a, b) => a.at - b.at)) {
          // Noted first: a stop in the middle leaves one result unsent rather than sent twice.
          this.seen(e.id, r.of, r.at);
          await this.send(p, r);
        }
      }
    } finally { this.busy = false; }
  }
  private seen(who: string, of: string, at: number): void { savePreferences(this.o.home, who, (p) => ({ ...p, seen: { ...p.seen, [of]: at } })); }

  start(): void { this.timer = setInterval(() => { void this.tick().catch((e: Error) => this.o.log?.(`results could not be handed over: ${e.message}`)); }, 2 * 60_000); this.timer.unref(); }
  stop(): void { clearInterval(this.timer); }
}
