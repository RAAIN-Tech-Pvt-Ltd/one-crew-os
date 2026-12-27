/**
 * What a person fills in for a job, whichever kind it is and wherever it runs, and the same as words of the schedule
 * command. A computer's jobs, a person's own jobs on a company server and their reports there are all made from it.
 */
import { signedInEmployee } from '../company/github-org.ts';
import { hasRegistry } from '../company/people.ts';
import { ghApi, type GitHubApi } from '../roles/github.ts';
import type { Ready } from './library.ts';
import type { Job } from './schedule.ts';
import type { Made } from './shared.ts';
import { BUILT_IN } from './templates.ts';

export interface JobPlan {
  title: string; kind: Ready['kind']; task: string; at: string; budget: number;
  mode?: string; check?: string; missed?: string; repo?: string; agent?: string; account?: string; model?: string; made?: Made;
}

/** An id nobody uses yet, close to the name. */
export function freeId(used: readonly string[], name: string): string {
  const base = /^[a-z0-9]/.test(name) ? name.slice(0, 34) : 'job';
  for (let n = 1; ; n++) { const id = n === 1 ? base : `${base}-${n}`; if (!used.includes(id)) return id; }
}

const common = (p: Partial<JobPlan>): string[] => [
  ...(p.title ? ['--title', p.title] : []), ...(p.at ? ['--at', p.at] : []), ...(p.missed ? ['--missed', p.missed] : []), ...(p.made ? ['--made-from', JSON.stringify(p.made)] : []),
];
/** Everything after `schedule add <id>`. */
export function argsOf(p: JobPlan): string[] {
  const agent = ['--agent', p.agent ?? 'any', ...(p.account ? ['--account', p.account] : []), ...(p.model ? ['--model', p.model] : []), '--prompt', p.task, '--mode', p.mode ?? 'report', '--budget', String(p.budget), ...(p.repo ? ['--repo', p.repo] : [])];
  const by: Record<JobPlan['kind'], () => string[]> = {
    briefing: () => ['--briefing', '--prompt', p.task, '--budget', String(p.budget)],
    // A built-in one of the schedule also carries which size of model does which part.
    agent: () => [...(p.made && Object.hasOwn(BUILT_IN, p.made.name) ? ['--template', p.made.name] : []), ...agent],
    check: () => ['--check', p.check ?? ''],
    pulls: () => ['--pulls'],
  };
  return [...by[p.kind](), ...common(p)];
}
/** Everything after `schedule edit <id>`: only what is given changes, and an empty account or model is taken away. */
export function editArgs(p: Partial<JobPlan>, seen?: string): string[] {
  return [
    ...common(p), ...(p.task ? ['--prompt', p.task] : []), ...(p.budget !== undefined ? ['--budget', String(p.budget)] : []), ...(p.mode ? ['--mode', p.mode] : []), ...(p.check ? ['--check', p.check] : []),
    ...(p.agent ? ['--agent', p.agent] : []), ...(p.account !== undefined ? ['--account', p.account || 'none'] : []), ...(p.model !== undefined ? ['--model', p.model || 'none'] : []), ...(p.repo ? ['--repo', p.repo] : []), ...(seen ? ['--seen', seen] : []),
  ];
}
export const kindOf = (j: Job): JobPlan['kind'] | 'command' | 'other' => (j.check === 'briefing' || j.check === 'agent' || j.check === 'command' ? j.check : j.check === 'qa' ? (j.pulls ? 'pulls' : 'other') : ['role', 'role-events', 'social'].includes(j.check) ? 'other' : 'check');

const known = new Map<string, { at: number; who?: string }>();
/** The employee at this computer, for whose own and whose department's ready-made jobs count; nobody where there is no registry or no GitHub sign-in. */
export function whoHere(root: string, api: GitHubApi = ghApi): { who?: string } {
  if (!hasRegistry(root)) return {};
  const had = known.get(root);
  if (had && Date.now() - had.at < 5 * 60_000) return had.who ? { who: had.who } : {};
  let who: string | undefined;
  try { who = signedInEmployee(root, api).employee.id; } catch { /* not signed in: only what everybody has is shown */ }
  known.set(root, { at: Date.now(), ...(who ? { who } : {}) });
  return who ? { who } : {};
}
