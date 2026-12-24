/**
 * What starts a role on its own: its cadence, through one job in the schedule, and GitHub events, polled by the
 * `role-events` job on this computer's runner. A role never spends past its monthly budget: a run that could take it
 * over is not started, and the Inbox says why.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from '../state.ts';
import { readSchedule, writeSchedule } from '../schedule/file.ts';
import type { Job } from '../schedule/schedule.ts';
import type { GitHubApi } from './github.ts';
import type { Pack, RoleSettings } from './pack.ts';
import { addNote, type RoleStore } from './store.ts';

/** The schedule job that runs a role on its cadence. */
export const roleJobId = (name: string): string => `role-${name}`;
/** The schedule job that polls GitHub for the events roles listen for, and moves unanswered notes up on their deadline. */
export const EVENTS_JOB = 'role-events';
export const EVENTS_EVERY = 'every 15m';

/** The events polled from GitHub; `date` is a role's cadence and needs no poll. */
export const POLLED = ['ci-failed', 'release-published', 'issue-labelled'] as const;
export type Polled = (typeof POLLED)[number];

/**
 * Brings the schedule in line with the roles that are on: one job per enabled role with a cadence, carrying the pack's
 * cadence and its per-run budget, and the events job while any enabled role listens for a GitHub event. Jobs of roles
 * that are off are removed; their findings stay. Other jobs are left as they are, and a paused role job stays paused.
 */
export function syncSchedule(root: string, packs: readonly Pack[], settings: Pick<RoleSettings, 'enabled' | 'placement' | 'notify'>): { added: string[]; removed: string[] } {
  const file = readSchedule(root);
  const on = packs.filter((p) => settings.enabled.includes(p.name));
  const want = new Map<string, Job>();
  for (const p of on) if (p.cadence) want.set(roleJobId(p.name), { id: roleJobId(p.name), check: 'role', role: p.name, at: p.cadence, budgetUsd: p.budget.run, ...(settings.placement?.[p.name] ? { runner: settings.placement[p.name] } : {}), ...(settings.notify?.[p.name] ? { notify: settings.notify[p.name] } : {}) });
  // The events job also moves unanswered notes up on their deadline, so it runs while any role is on.
  if (on.length) want.set(EVENTS_JOB, { id: EVENTS_JOB, check: 'role-events', at: EVENTS_EVERY });
  const ours = (j: Job): boolean => j.check === 'role' || j.check === 'role-events';
  const removed = file.jobs.filter((j) => ours(j) && !want.has(j.id)).map((j) => j.id);
  const jobs = file.jobs.filter((j) => !ours(j) || want.has(j.id));
  const added: string[] = [];
  for (const [id, job] of want) {
    const at = jobs.findIndex((j) => j.id === id);
    if (at < 0) { jobs.push(job); added.push(id); } else jobs[at] = { ...job, ...(jobs[at]!.paused ? { paused: true } : {}) };
  }
  if (JSON.stringify(jobs) !== JSON.stringify(file.jobs)) writeSchedule(root, { ...file, jobs });
  return { added, removed };
}

const monthStart = (now: number): number => { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), 1).getTime(); };

/** Dollars the role has spent this calendar month, from its run log. */
export function spentThisMonth(store: RoleStore, role: string, now: number): number {
  const from = monthStart(now);
  return store.runs().filter((r) => r.role === role && r.at >= from).reduce((t, r) => t + (r.spent || 0), 0);
}

export interface RoleSpend { role: string; month: string; spent: number; budget: number; runs: number; ok: number; failed: number; refused: number }

/** This month's spend and outcomes for every role that has a pack, most spent first. */
export function spendByRole(store: RoleStore, packs: readonly Pick<Pack, 'name' | 'budget'>[], now: number): RoleSpend[] {
  const from = monthStart(now);
  const runs = store.runs().filter((r) => r.at >= from);
  const month = new Date(now).toISOString().slice(0, 7);
  return packs.map((p) => {
    const mine = runs.filter((r) => r.role === p.name);
    const n = (o: string): number => mine.filter((r) => r.outcome === o).length;
    return { role: p.name, month, spent: Math.round(mine.reduce((t, r) => t + (r.spent || 0), 0) * 100) / 100, budget: p.budget.month, runs: mine.length, ok: n('ok'), failed: n('failed'), refused: n('refused') };
  }).sort((a, b) => b.spent - a.spent || b.runs - a.runs || a.role.localeCompare(b.role));
}

/**
 * Why a run may not start, or undefined when it may. A run may cost up to the pack's per-run budget, so it starts only
 * when that still fits in the month. A refusal is logged as a refused run and kept as one Inbox item for the month.
 */
export function capReached(store: RoleStore, pack: Pick<Pack, 'name' | 'budget'>, trigger: string, now: number, cap?: number): string | undefined {
  const spent = spentThisMonth(store, pack.name, now);
  const limit = Math.min(pack.budget.month, cap ?? Infinity);
  if (spent + pack.budget.run <= limit) return undefined;
  const reason = `${pack.name} has spent $${spent.toFixed(2)} of its $${limit} monthly budget, and one run may cost $${pack.budget.run}; it starts again next month or when the budget is raised`;
  store.log({ at: now, role: pack.name, trigger, outcome: 'refused', reason, findings: 0, spent: 0 });
  const month = new Date(now).toISOString().slice(0, 7);
  addNote(store, pack.name, `${pack.name} is at its monthly budget (${month})`, [reason], now);
  return reason;
}

export interface GitHubEvent { kind: Polled; repo: string; key: string; title: string }

/** Reads the recent events of one repository. Each key is stable, so an event is acted on once. */
export function readEvents(api: GitHubApi, repo: string, kinds: ReadonlySet<Polled>): GitHubEvent[] {
  const out: GitHubEvent[] = [];
  if (kinds.has('ci-failed')) {
    const r = api.call('GET', `repos/${repo}/actions/runs?status=failure&per_page=20`) as { workflow_runs?: { id: number; name?: string; head_branch?: string }[] };
    for (const w of r?.workflow_runs ?? []) out.push({ kind: 'ci-failed', repo, key: `ci-failed:${repo}:${w.id}`, title: `${w.name ?? 'a workflow'} failed on ${w.head_branch ?? 'a branch'}` });
  }
  if (kinds.has('release-published')) {
    const r = api.call('GET', `repos/${repo}/releases?per_page=10`) as { id: number; tag_name?: string; draft?: boolean }[];
    for (const x of Array.isArray(r) ? r : []) if (!x.draft) out.push({ kind: 'release-published', repo, key: `release-published:${repo}:${x.id}`, title: `release ${x.tag_name ?? x.id} published` });
  }
  if (kinds.has('issue-labelled')) {
    const r = api.call('GET', `repos/${repo}/issues/events?per_page=50`) as { id: number; event?: string; label?: { name?: string }; issue?: { number?: number } }[];
    for (const x of Array.isArray(r) ? r : []) if (x.event === 'labeled') out.push({ kind: 'issue-labelled', repo, key: `issue-labelled:${repo}:${x.id}`, title: `#${x.issue?.number ?? '?'} labelled ${x.label?.name ?? ''}`.trim() });
  }
  return out;
}

interface Seen { repos: Record<string, string[]> }
const seenFile = (store: RoleStore): string => join(store.dir, 'events.json');
const KEEP = 500;

/**
 * Polls each watched repository and returns the events no earlier poll saw, with the enabled roles that listen for
 * each. The first poll of a repository only notes what is already there, so switching on a role does not replay
 * yesterday's failures.
 */
export function newEvents(store: RoleStore, api: GitHubApi, packs: readonly Pack[], settings: Pick<RoleSettings, 'enabled' | 'repositories'>): { event: GitHubEvent; roles: string[] }[] {
  const on = packs.filter((p) => settings.enabled.includes(p.name));
  const kinds = new Set(on.flatMap((p) => p.events).filter((e): e is Polled => (POLLED as readonly string[]).includes(e)));
  if (!kinds.size) return [];
  const seen: Seen = existsSync(seenFile(store)) ? JSON.parse(readFileSync(seenFile(store), 'utf8')) as Seen : { repos: {} };
  const found: { event: GitHubEvent; roles: string[] }[] = [];
  for (const repo of settings.repositories ?? []) {
    const events = readEvents(api, repo, kinds);
    const first = !seen.repos[repo];
    const known = new Set(seen.repos[repo] ?? []);
    for (const e of events) {
      if (known.has(e.key)) continue;
      known.add(e.key);
      if (first) continue;
      const roles = on.filter((p) => p.events.includes(e.kind)).map((p) => p.name);
      if (roles.length) found.push({ event: e, roles });
    }
    seen.repos[repo] = [...known].slice(-KEEP);
  }
  writeJsonAtomic(seenFile(store), seen);
  return found;
}
