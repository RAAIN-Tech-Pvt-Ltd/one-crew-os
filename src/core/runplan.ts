/**
 * A plan for one run: structured tasks a person can read and change before work starts, and that the agent updates
 * as it learns, saying what changed and why. It is not the cross-session work map (`onecrew work`); a plan may name
 * the work item it serves. Rules: nothing runs before approval, a task starts only when what it depends on is
 * complete, completing a task needs evidence, completed work is never edited, and every change after approval is
 * recorded with a reason.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { redact } from './agentops/failures.ts';
import { readJson, writeJsonAtomic } from './state.ts';

export type TaskStatus = 'pending' | 'in progress' | 'completed' | 'failed' | 'blocked' | 'skipped';
export type Priority = 'high' | 'normal' | 'low';

export interface Task {
  id: string;
  title: string;
  description: string;
  objective: string;
  status: TaskStatus;
  dependsOn: string[];
  priority: Priority;
  /** Files the task is expected to touch. */
  files: string[];
  /** How anyone can tell the task is done. */
  validation: string[];
  /** What showed it was done, or why it failed, was blocked or was skipped. */
  evidence: string[];
}

export interface Revision { at: string; by: string; what: string; why: string }

export interface Plan {
  id: string;
  title: string;
  /** The work item (`onecrew work`) this run belongs to. */
  workItem?: string;
  state: 'draft' | 'approved' | 'running' | 'done';
  tasks: Task[];
  revisions: Revision[];
  createdAt: string;
}

export interface Ctx { by: string; now?: () => number }
const stamp = (c: Ctx): string => new Date((c.now ?? Date.now)()).toISOString();
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export class PlanError extends Error {}
const fail = (m: string): never => { throw new PlanError(m); };

const slug = (t: string): string => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'plan';

export function newPlan(title: string, o: { workItem?: string; id?: string } = {}, c: Ctx = { by: 'person' }): Plan {
  if (!title.trim()) fail('a plan needs a title');
  return { id: o.id ?? `${slug(title)}-${(c.now ?? Date.now)().toString(36)}`, title: title.trim(), ...(o.workItem ? { workItem: o.workItem } : {}), state: 'draft', tasks: [], revisions: [], createdAt: stamp(c) };
}

/** A request that needs no ceremony: one task, already approved. */
export function quickPlan(request: string, c: Ctx = { by: 'agent' }): Plan {
  const p = newPlan(request.split('\n')[0]!.slice(0, 80), {}, c);
  p.tasks.push({ id: 't1', title: p.title, description: request.trim(), objective: p.title, status: 'pending', dependsOn: [], priority: 'normal', files: [], validation: [], evidence: [] });
  p.state = 'approved';
  p.revisions.push({ at: stamp(c), by: c.by, what: 'created a one-task plan', why: 'a simple request needs no breakdown' });
  return p;
}

const find = (p: Plan, id: string): Task => p.tasks.find((t) => t.id === id) ?? fail(`no task '${id}' in plan ${p.id}. Tasks: ${p.tasks.map((t) => t.id).join(', ') || 'none'}`);

/** Throws on a missing dependency, a self-dependency or a cycle, naming the path. */
export function checkGraph(p: Plan): void {
  const ids = new Set(p.tasks.map((t) => t.id));
  for (const t of p.tasks) for (const d of t.dependsOn) {
    if (!ids.has(d)) fail(`${t.id} depends on '${d}', which is not in the plan`);
    if (d === t.id) fail(`${t.id} depends on itself`);
  }
  const state = new Map<string, 1 | 2>();
  const walk = (id: string, path: string[]): void => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) fail(`dependency cycle: ${[...path.slice(path.indexOf(id)), id].join(' -> ')}`);
    state.set(id, 1);
    for (const d of find(p, id).dependsOn) walk(d, [...path, id]);
    state.set(id, 2);
  };
  for (const t of p.tasks) walk(t.id, []);
}

const started = (p: Plan): boolean => p.state === 'running' || p.state === 'done' || p.tasks.some((t) => t.status !== 'pending');

function record(p: Plan, c: Ctx, what: string, why: string): void {
  p.revisions.push({ at: stamp(c), by: c.by, what, why: redact(why) });
}

/** Changing a plan once work has started needs a reason, so the plan always says what changed and why. */
function reasonFor(p: Plan, why: string | undefined, what: string): string {
  if (started(p) || p.state === 'approved') { if (!why?.trim()) fail(`${what}: the plan is already approved, so say why it changes (--why "...")`); return why!.trim(); }
  return why?.trim() ?? 'before approval';
}

export interface TaskInput { id?: string; title: string; description?: string; objective?: string; dependsOn?: string[]; priority?: Priority; files?: string[]; validation?: string[] }

export function addTask(plan: Plan, t: TaskInput, c: Ctx, why?: string): Plan {
  const p = clone(plan);
  if (p.state === 'done') fail('the plan is finished');
  if (!t.title.trim()) fail('a task needs a title');
  const id = t.id ?? `t${p.tasks.length + 1}`;
  if (p.tasks.some((x) => x.id === id)) fail(`task '${id}' already exists`);
  const reason = reasonFor(p, why, `adding ${id}`);
  p.tasks.push({ id, title: t.title.trim(), description: t.description ?? '', objective: t.objective ?? t.title.trim(), status: 'pending', dependsOn: t.dependsOn ?? [], priority: t.priority ?? 'normal', files: t.files ?? [], validation: t.validation ?? [], evidence: [] });
  checkGraph(p);
  record(p, c, `added ${id}: ${t.title.trim()}`, reason);
  return p;
}

export function amendTask(plan: Plan, id: string, change: Partial<Omit<TaskInput, 'id'>>, c: Ctx, why?: string): Plan {
  const p = clone(plan);
  const t = find(p, id);
  if (t.status === 'completed') fail(`${id} is completed and is not edited; add a new task instead`);
  const reason = reasonFor(p, why, `changing ${id}`);
  const what: string[] = [];
  for (const [k, v] of Object.entries(change)) {
    if (v === undefined) continue;
    if (JSON.stringify((t as unknown as Record<string, unknown>)[k]) === JSON.stringify(v)) continue;
    (t as unknown as Record<string, unknown>)[k] = v;
    what.push(k);
  }
  if (!what.length) fail(`nothing to change in ${id}`);
  checkGraph(p);
  record(p, c, `changed ${id}: ${what.join(', ')}`, reason);
  return p;
}

export function removeTask(plan: Plan, id: string, c: Ctx, why?: string): Plan {
  const p = clone(plan);
  const t = find(p, id);
  if (t.status !== 'pending') fail(`${id} is ${t.status}; only a pending task is removed (skip it with a reason instead)`);
  const dependents = p.tasks.filter((x) => x.dependsOn.includes(id)).map((x) => x.id);
  if (dependents.length) fail(`${dependents.join(', ')} depend on ${id}; change them first`);
  const reason = reasonFor(p, why, `removing ${id}`);
  p.tasks = p.tasks.filter((x) => x.id !== id);
  record(p, c, `removed ${id}: ${t.title}`, reason);
  return p;
}

/** Nothing runs before this. A plan with a cycle, a missing dependency or no tasks cannot be approved. */
export function approve(plan: Plan, c: Ctx): Plan {
  const p = clone(plan);
  if (p.state !== 'draft') fail(`the plan is already ${p.state}`);
  if (!p.tasks.length) fail('there are no tasks to approve');
  checkGraph(p);
  p.state = 'approved';
  record(p, c, 'approved the plan', `${p.tasks.length} task(s)`);
  return p;
}

const ready = (p: Plan, t: Task): boolean => t.status === 'pending' && t.dependsOn.every((d) => find(p, d).status === 'completed' || find(p, d).status === 'skipped');

export function start(plan: Plan, id: string, c: Ctx): Plan {
  const p = clone(plan);
  if (p.state === 'draft') fail('the plan is not approved yet; nothing runs before approval');
  if (p.state === 'done') fail('the plan is finished');
  const t = find(p, id);
  if (!['pending', 'blocked', 'failed'].includes(t.status)) fail(`${id} is ${t.status}`);
  const waiting = t.dependsOn.filter((d) => !['completed', 'skipped'].includes(find(p, d).status));
  if (waiting.length) fail(`${id} waits for ${waiting.join(', ')}`);
  const active = p.tasks.find((x) => x.status === 'in progress');
  if (active) fail(`${active.id} is in progress; finish or block it first`);
  t.status = 'in progress';
  p.state = 'running';
  record(p, c, `started ${id}`, 'dependencies are complete');
  return p;
}

function finish(plan: Plan, id: string, status: 'completed' | 'failed' | 'blocked' | 'skipped', note: string, c: Ctx): Plan {
  const p = clone(plan);
  const t = find(p, id);
  if (status === 'skipped' ? t.status !== 'pending' && t.status !== 'blocked' : t.status !== 'in progress') fail(`${id} is ${t.status}, not ${status === 'skipped' ? 'pending' : 'in progress'}`);
  if (!note.trim()) fail(status === 'completed' ? `${id} cannot be completed without evidence: say what shows it is done` : `${id}: say why it is ${status}`);
  t.status = status;
  t.evidence.push(redact(note.trim()));
  record(p, c, `${status} ${id}`, note.trim());
  if (p.tasks.every((x) => x.status === 'completed' || x.status === 'skipped')) { p.state = 'done'; record(p, c, 'finished the plan', 'every task is completed or skipped'); }
  return p;
}

export const complete = (p: Plan, id: string, evidence: string, c: Ctx): Plan => finish(p, id, 'completed', evidence, c);
export const failTask = (p: Plan, id: string, reason: string, c: Ctx): Plan => finish(p, id, 'failed', reason, c);
export const blockTask = (p: Plan, id: string, reason: string, c: Ctx): Plan => finish(p, id, 'blocked', reason, c);
export const skipTask = (p: Plan, id: string, reason: string, c: Ctx): Plan => finish(p, id, 'skipped', reason, c);

export interface View { active?: Task; next: Task[]; waiting: Task[]; remaining: Task[]; done: Task[] }

/** The active task, what can start now, what waits on something, and what is finished: always derivable from the plan. */
export function view(p: Plan): View {
  const order: Record<Priority, number> = { high: 0, normal: 1, low: 2 };
  const open = p.tasks.filter((t) => !['completed', 'skipped'].includes(t.status));
  return {
    ...(p.tasks.find((t) => t.status === 'in progress') ? { active: p.tasks.find((t) => t.status === 'in progress')! } : {}),
    next: p.tasks.filter((t) => ready(p, t)).sort((a, b) => order[a.priority] - order[b.priority]),
    waiting: p.tasks.filter((t) => t.status === 'pending' && !ready(p, t)),
    remaining: open,
    done: p.tasks.filter((t) => ['completed', 'skipped'].includes(t.status)),
  };
}

export function render(p: Plan): string[] {
  const v = view(p);
  const out = [`${p.title}  [${p.state}]${p.workItem ? `  work item ${p.workItem}` : ''}  (${v.done.length} of ${p.tasks.length} done)`];
  if (v.active) out.push(`  NOW   ${v.active.id}  ${v.active.title}`);
  for (const t of p.tasks) {
    out.push(`  ${t.status.padEnd(11)} ${t.id}  ${t.title}${t.priority !== 'normal' ? `  (${t.priority})` : ''}${t.dependsOn.length ? `  after ${t.dependsOn.join(', ')}` : ''}`);
    if (t.files.length) out.push(`              files: ${t.files.join(', ')}`);
    if (t.validation.length) out.push(`              done when: ${t.validation.join('; ')}`);
    for (const e of t.evidence) out.push(`              evidence: ${e}`);
  }
  if (!v.active && v.next.length) out.push(`  NEXT  ${v.next.map((t) => t.id).join(', ')}`);
  if (p.state === 'draft') out.push('  Not approved: nothing runs. Change it (amend, add, remove), then: onecrew runplan approve');
  return out;
}

// ---- storage and the command ---------------------------------------------------------------------------------------

export class PlanStore {
  private readonly dir: string;
  constructor(dir: string) { this.dir = dir; }
  private file(id: string): string { return join(this.dir, `${id.replace(/[^A-Za-z0-9._-]/g, '-')}.json`); }
  save(p: Plan): void { writeJsonAtomic(this.file(p.id), p); }
  get(id: string): Plan | null { return existsSync(this.file(id)) ? readJson<Plan | null>(this.file(id), null) : null; }
  list(): Plan[] { return existsSync(this.dir) ? readdirSync(this.dir).filter((f) => f.endsWith('.json')).flatMap((f) => { const p = readJson<Plan | null>(join(this.dir, f), null); return p ? [p] : []; }).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) : []; }
  /** The newest plan that is not finished, the one a command means when no id is given. */
  current(): Plan | null { return this.list().find((p) => p.state !== 'done') ?? this.list()[0] ?? null; }
}

export const RUNPLAN_HELP = `onecrew runplan new "<title>" [--work <item>]       start a plan (nothing runs until it is approved)
onecrew runplan quick "<request>"                  a one-task, already approved plan for a simple request
onecrew runplan add "<title>" [--after t1,t2] [--priority high|low] [--files a,b] [--done-when "x;y"] [--why "..."]
onecrew runplan amend <task> [--title ..] [--after ..] [--files ..] [--done-when ..] [--priority ..] --why "..."
onecrew runplan remove <task> [--why "..."]        approve | start <task> | done <task> --evidence "..." | fail | block | skip <task> --why "..."
onecrew runplan show [--json] | revisions | list   [--plan <id>] picks another plan; the newest unfinished one is used otherwise
After approval every change needs --why, and is recorded with who made it and when. A completed task is never edited.`;

export function runPlanCommand(args: string[], dir: string, out: (t: string) => void, by = 'person', now?: () => number): number {
  const store = new PlanStore(dir);
  const flag = (n: string): string | undefined => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1]; };
  const list = (n: string): string[] | undefined => { const v = flag(n); return v === undefined ? undefined : v.split(/[,;]/).map((s) => s.trim()).filter(Boolean); };
  const ctx: Ctx = { by, ...(now ? { now } : {}) };
  const positional = args.slice(1).filter((a, i, all) => !a.startsWith('--') && !(i > 0 && all[i - 1]!.startsWith('--')));
  const [sub = 'show'] = args;
  try {
    if (sub === 'new') { const p = newPlan(positional.join(' '), { ...(flag('--work') ? { workItem: flag('--work')! } : {}) }, ctx); store.save(p); out(`Plan ${p.id} started. Add tasks: onecrew runplan add "<title>"`); return 0; }
    if (sub === 'quick') { const p = quickPlan(positional.join(' '), ctx); store.save(p); out(`Plan ${p.id}: one task, approved. Start it: onecrew runplan start t1`); return 0; }
    if (sub === 'list') { for (const p of store.list()) out(`${p.id}  ${p.state.padEnd(8)} ${p.tasks.filter((t) => t.status === 'completed').length}/${p.tasks.length}  ${p.title}`); return 0; }
    const plan = flag('--plan') ? store.get(flag('--plan')!) : store.current();
    if (!plan) { out('No plan. Start one: onecrew runplan new "<title>"'); return 1; }
    const why = flag('--why');
    const save = (p: Plan, say: string): number => { store.save(p); out(say); return 0; };
    switch (sub) {
      case 'show': for (const l of args.includes('--json') ? [JSON.stringify(plan, null, 2)] : render(plan)) out(l); return 0;
      case 'revisions': for (const r of plan.revisions) out(`${r.at}  ${r.by}: ${r.what}  (why: ${r.why})`); return 0;
      case 'add': return save(addTask(plan, { title: positional.join(' '), ...(list('--after') ? { dependsOn: list('--after')! } : {}), ...(flag('--priority') ? { priority: flag('--priority') as Priority } : {}), ...(list('--files') ? { files: list('--files')! } : {}), ...(list('--done-when') ? { validation: list('--done-when')! } : {}), ...(flag('--objective') ? { objective: flag('--objective')! } : {}) }, ctx, why), 'Added.');
      case 'amend': return save(amendTask(plan, positional[0] ?? '', { ...(flag('--title') ? { title: flag('--title')! } : {}), ...(list('--after') ? { dependsOn: list('--after')! } : {}), ...(list('--files') ? { files: list('--files')! } : {}), ...(list('--done-when') ? { validation: list('--done-when')! } : {}), ...(flag('--priority') ? { priority: flag('--priority') as Priority } : {}) }, ctx, why), 'Changed.');
      case 'remove': return save(removeTask(plan, positional[0] ?? '', ctx, why), 'Removed.');
      case 'approve': return save(approve(plan, ctx), 'Approved. Start a task: onecrew runplan start <task>');
      case 'start': return save(start(plan, positional[0] ?? '', ctx), `Started ${positional[0]}.`);
      case 'done': return save(complete(plan, positional[0] ?? '', flag('--evidence') ?? '', ctx), `Completed ${positional[0]}.`);
      case 'fail': return save(failTask(plan, positional[0] ?? '', why ?? '', ctx), `Marked ${positional[0]} failed.`);
      case 'block': return save(blockTask(plan, positional[0] ?? '', why ?? '', ctx), `Marked ${positional[0]} blocked.`);
      case 'skip': return save(skipTask(plan, positional[0] ?? '', why ?? '', ctx), `Skipped ${positional[0]}.`);
      default: out(RUNPLAN_HELP); return 2;
    }
  } catch (err) {
    if (err instanceof PlanError) { out(err.message); return 1; }
    throw err;
  }
}
