/**
 * Plan, implement and review in one Agents tab session, each stage on its own route. The routes, the stage prompts and
 * the account switching at a usage limit are the ones scheduled jobs use (`schedule/routes.ts`, `schedule/agent-job.ts`,
 * `schedule/agent-run.ts`); this file only gives a session the same three stages.
 */
import { spawnSync } from 'node:child_process';
import { onecrewEntry } from '../entry.ts';
import type { RunState, RunStore } from '../runs/store.ts';
import { planPrompt, realSeams, agentPrompt, reviewPrompt, type AgentSeams } from '../schedule/agent-job.ts';
import { kindOf, STAGES, type Stage } from '../routing/kinds.ts';
import { parseRoutes, showRoutes } from '../routing/route.ts';
import type { Job } from '../schedule/schedule.ts';
import type { PaneSession } from './sessions.ts';

const STAGE_STATE: Record<Stage, RunState> = { plan: 'PLANNING', implement: 'EXECUTING', review: 'REVIEWING' };

export const STAGE_COMMANDS = ['/plan-with', '/implement-with', '/review-with', '/stages', '/staged'];

const specOf = (s: PaneSession, stage: Stage): string => s.stages?.[stage] ?? 'automatic';

export const showStages = (s: PaneSession): string => `${s.id}: ${STAGES.map((st) => `${st} ${specOf(s, st)}`).join(' · ')}   (set: /plan-with <route>, /implement-with <route>, /review-with <route>; run: /staged <request>)`;

/** Sets one stage's route; `auto` clears it. Returns the session to save and the answer. */
export function setStage(s: PaneSession, stage: Stage, spec: string): { session: PaneSession; answer: string } {
  if (!spec) return { session: s, answer: `${stage}: ${specOf(s, stage)}   (change: /${stage}-with provider:model@account, every part optional, or auto)` };
  const stages = { ...(s.stages ?? {}) };
  if (spec === 'auto') delete stages[stage];
  else {
    try { parseRoutes(spec); } catch (e) { return { session: s, answer: (e as Error).message }; }
    stages[stage] = spec;
  }
  const next: PaneSession = { ...s, stages };
  if (!Object.keys(stages).length) delete next.stages;
  return { session: next, answer: `${s.id} ${stage}: ${stages[stage] ?? 'automatic'}` };
}

/** The job that stands for the session while a staged request runs: the same shape a scheduled job has. */
export function jobFor(s: PaneSession): Job {
  const routes: NonNullable<Job['routes']> = {};
  for (const st of STAGES) { const spec = s.stages?.[st]; if (spec) { const list = parseRoutes(spec); routes[st] = list.length === 1 ? list[0]! : list; } }
  return { id: `session-${s.id}`.toLowerCase().replace(/[^a-z0-9-]/g, '-'), check: 'agent', at: 'manual', agent: s.provider, ...(Object.keys(routes).length ? { routes } : {}) } as Job;
}

export interface StagedResult { text: string; ok: boolean; stages: { stage: Stage; account?: string; model?: string; note?: string }[] }

/** Plan (reads only), implement, review (reads only), for one request. A stage that fails or waits ends the run and says why. */
export async function runStaged(request: string, s: PaneSession, root: string, home: string | undefined, seams: Pick<AgentSeams, 'agent' | 'git'> = realSeams, runs?: RunStore): Promise<StagedResult> {
  const job = jobFor(s);
  const d = { root, onecrew: [process.execPath, onecrewEntry()], store: null, ...(home ? { home } : {}) } as Parameters<AgentSeams['agent']>[3];
  const dir = s.dir ?? root;
  const ran: StagedResult['stages'] = [];
  const lines: string[] = [];
  const stop = (stage: Stage, note: string): StagedResult => { ran.push({ stage, note }); lines.push(`${stage} did not finish: ${note}`); return close({ text: lines.join('\n'), ok: false, stages: ran }); };
  // The run record is what the web run view and the history read, so each stage is written into it as it starts and ends.
  const run = runs?.create({ session: s.id, provider: s.provider, account: s.account ?? s.provider, dir, request, pid: process.pid, decided: kindOf('', { stage: 'plan' }) });
  const begin = (stage: Stage) => { if (!run) return; runs!.patch(run.id, { kind: stage }); runs!.move(run.id, STAGE_STATE[stage], `${stage} stage`); };
  const end = (stage: Stage, r: { code: number; account?: string; model?: string; note?: string }) => {
    if (run) runs!.event(run.id, 'stage', { stage, ok: r.code === 0, ...(r.account ? { account: r.account } : {}), ...(r.model ? { model: r.model } : {}), ...(r.note ? { note: r.note } : {}) });
  };
  const close = (res: StagedResult): StagedResult => { if (run) runs!.finish(run.id, res.ok, res.text, false); return res; };
  const task = `The request:\n<request>\n${request.slice(0, 8000)}\n</request>`;

  begin('plan');
  const planned = await seams.agent(planPrompt(job, '', task), dir, 30, d, job, 'plan');
  end('plan', planned);
  if (planned.code !== 0) return stop('plan', planned.note ?? `exit ${planned.code}`);
  ran.push({ stage: 'plan', ...(planned.account ? { account: planned.account } : {}), ...(planned.model ? { model: planned.model } : {}) });
  lines.push(`plan (${planned.model ?? specOf(s, 'plan')}${planned.account ? ` on ${planned.account}` : ''}):\n${planned.text ?? ''}`);

  begin('implement');
  const done = await seams.agent(agentPrompt(job, '', task, planned.text ?? ''), dir, 60, d, job, 'implement');
  end('implement', done);
  if (done.code !== 0) return stop('implement', done.note ?? `exit ${done.code}`);
  ran.push({ stage: 'implement', ...(done.account ? { account: done.account } : {}), ...(done.model ? { model: done.model } : {}) });
  lines.push(`implement (${done.model ?? specOf(s, 'implement')}${done.account ? ` on ${done.account}` : ''}):\n${done.text ?? ''}`);

  const diff = seams.git(['diff', 'HEAD'], dir);
  begin('review');
  const reviewed = await seams.agent(reviewPrompt(job, diff.code === 0 ? diff.out.slice(0, 40000) : '(the change could not be read)'), dir, 30, d, job, 'review');
  end('review', reviewed);
  if (reviewed.code !== 0) return stop('review', reviewed.note ?? `exit ${reviewed.code}`);
  ran.push({ stage: 'review', ...(reviewed.account ? { account: reviewed.account } : {}), ...(reviewed.model ? { model: reviewed.model } : {}) });
  lines.push(`review (${reviewed.model ?? specOf(s, 'review')}${reviewed.account ? ` on ${reviewed.account}` : ''}):\n${reviewed.text ?? ''}`);
  return close({ text: lines.join('\n\n'), ok: true, stages: ran });
}

export const gitSeam: AgentSeams['git'] = (args, cwd) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }); return { code: r.status ?? 1, out: r.stdout ?? '' }; };
export { showRoutes };
