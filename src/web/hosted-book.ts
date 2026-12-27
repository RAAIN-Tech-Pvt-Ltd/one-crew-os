/** One person's jobs on a company server: their reports, which the server writes, and their agent's jobs, which run in an account of their own. */
import type { Briefings } from '../core/host/briefings.ts';
import { MEMBER_AGENTS, type MemberView, type Members } from '../core/host/members.ts';
import type { Change } from '../core/schedule/change.ts';
import type { RunRecord } from '../core/schedule/check-run.ts';
import type { Job } from '../core/schedule/schedule.ts';
import type { Book } from './job-book.ts';

export function hostedBook(o: { me: string; members: Members; briefings: Briefings; access: string[]; manages: boolean }): Book {
  const { me, members, briefings } = o;
  // Asking for a person's own jobs starts a program as them, so one answer serves a whole request, until something changes.
  let own: { jobs: Job[]; lastRun: Record<string, number> } | undefined, view: MemberView | undefined;
  const allowed = (): boolean => { try { members.member(me); return true; } catch { return false; } };
  const theirs = (): { jobs: Job[]; lastRun: Record<string, number> } => (own ??= allowed() ? members.jobs(me) : { jobs: [], lastRun: {} });
  const seen = (): MemberView => (view ??= members.view(me));
  const isReport = (id: string): boolean => briefings.jobs(me).some((j) => j.id === id);
  /** Where a change goes; after it, what was read before no longer counts. */
  const at = async (id: string, report: () => unknown, job: () => unknown): Promise<unknown> => { try { return await (isReport(id) ? report() : job()); } finally { own = undefined; } };
  return {
    jobs: () => [...briefings.jobs(me), ...theirs().jobs],
    lastRun: () => ({ ...theirs().lastRun, ...briefings.lastRuns(me) }),
    changes: (): Change[] => [...briefings.changes(me), ...(allowed() ? members.changes(me) : [])].sort((a, b) => a.at - b.at),
    running: (id) => briefings.isRunning(me, id),
    missing: (kind) => {
      if (kind === 'briefing') return briefings.spent(me).limit > 0 ? undefined : { why: 'Scheduled reports are switched off for this company. An owner sets a monthly amount for them under Settings, Assistants.', go: o.manages ? '/settings?part=assistants' : '' };
      if (kind !== 'agent') return { why: 'This runs on your own computer: open OneCrew OS there and add it on its Scheduled jobs page.', go: '' };
      if (!o.access.length) return { why: 'Your GitHub teams give you no repository yet, so there is nothing for an agent to work on.', go: '' };
      const v = seen();
      if (!v.allowed) return { why: v.why ?? 'Running your own agent here is not switched on for you.', go: o.manages ? '/server?tab=people' : '' };
      if (!v.github || !v.agents.some((a) => a.connected)) return { why: 'Sign in to GitHub and to your own coding agent first.', go: '/connections' };
      return undefined;
    },
    add: async (id, p) => {
      if (p.kind === 'briefing') return briefings.add(me, id, p);
      const agent = p.agent ?? seen().agents.find((a) => a.connected)?.id ?? MEMBER_AGENTS[0];
      try { return members.addJob(me, { id, at: p.at, repo: p.repo ?? '', agent, prompt: p.task, budget: String(p.budget), mode: p.mode === 'branch' ? 'propose' : p.mode ?? 'report', title: p.title, ...(p.model ? { model: p.model } : {}), ...(p.missed ? { missed: p.missed } : {}), ...(p.made ? { made: p.made } : {}) }); } finally { own = undefined; }
    },
    edit: (id, p, s) => at(id, () => briefings.edit(me, id, p, s), () => { const { account: _account, agent, ...rest } = p; return members.editJob(me, id, { ...rest, ...(agent && agent !== 'any' ? { agent } : {}) }, s); }),
    copy: (id, to) => at(id, () => briefings.copy(me, id, to), () => members.copyJob(me, id, to)),
    // A removed one is in neither list, so the log says whose it was.
    undo: async (id) => { try { return isReport(id) || briefings.changes(me).some((c) => c.job === id) ? briefings.undo(me, id) : members.undoJob(me, id); } finally { own = undefined; } },
    change: async (ids, what, until) => { const reports = ids.filter(isReport); try { if (reports.length) briefings.change(me, reports, what, until); for (const id of ids) if (!reports.includes(id)) members.changeJob(me, id, what, until); } finally { own = undefined; } },
    run: (id) => at(id, () => briefings.start(me, id), () => members.changeJob(me, id, 'run')),
    repos: () => o.access,
    modes: [{ value: 'report', label: 'A report, no changes' }, { value: 'propose', label: 'A draft pull request' }],
    agents: () => (allowed() ? seen().agents.filter((a) => a.connected).map((a) => ({ id: a.id, provider: a.id, label: '' })) : []),
    runs: async (): Promise<RunRecord[]> => [...briefings.runs(me), ...(allowed() ? await members.runs(me) : [])],
    spent: () => briefings.spent(me),
  };
}
