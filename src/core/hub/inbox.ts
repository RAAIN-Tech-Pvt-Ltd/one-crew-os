/**
 * A person's Inbox, as the hub may hold it (#261, route A in the mobile plan). A workspace sends a summary of its Inbox
 * through the person's signed-in session: each item's title, role, severity, state and the one line that says where approving
 * would write and under what title; the newest briefings' titles and first lines; each role's name and whether it is on; and
 * each scheduled job's name, kind, time and whether it is paused (stage 4); and which connections are there and each role
 * run's time, outcome, finding count and cost (stage 5); each project's name and whether it runs, and the open work
 * items' titles, states and who holds them. Never a
 * finding's detail or evidence, a diff, a run's output or a connection secret. The hub keeps it for that person alone.
 *
 * An item's `version` is its last change time, so a decision made on a phone can later be applied only to the item it
 * was made on (stage 3).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { briefings, connectionRows, inboxEntries, roleRows, roleRuns, roleSpend, type Where } from '../roles/service.ts';
import { SEVERITIES } from '../roles/store.ts';
import { readSchedule } from '../schedule/run.ts';
import { loadOptions } from '../standards/options.ts';
import { storeFor } from '../work/brief.ts';
import { openItems } from '../work/store.ts';
import { discoverProjects, loadConfig } from '../workspace.ts';
import { workspacePaths } from '../paths.ts';
import { isAlive } from '../proc.ts';
import { readJson } from '../state.ts';
import { secretIn } from './report.ts';

export const MAX_ITEMS = 200;
export const MAX_BRIEFINGS = 20;
export const MAX_RUNS = 20;
export const MAX_PROJECTS = 50;
export const MAX_WORK = 100;
const TITLE = 140;
const LINE = 200;
const NAME = /^[A-Za-z0-9][\w.-]{0,62}$/;
const ID = /^[\w.:-]{1,80}$/;
const JOB = /^[a-z0-9][a-z0-9-]{0,62}$/;
const KINDS = ['review', 'notify', 'question'] as const;
const STATES = ['open', 'approving', 'done', 'rejected', 'failed', 'read'] as const;
const ROLE_STATES = ['on', 'off', 'needs'] as const;
const OUTCOMES = ['ok', 'failed', 'refused'] as const;
const PROJECT_STATES = ['idle', 'running', 'exited', 'stopped', 'lost'] as const;
const WORK_STATES = ['todo', 'in-progress', 'blocked', 'review'] as const;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
const REPO = /^[A-Za-z0-9][\w.-]{0,99}\/[A-Za-z0-9][\w.-]{0,99}$/;

export interface InboxSummaryItem { id: string; kind: string; role: string; title: string; severity: string; status: string; version: number; createdAt: number; wouldWrite?: string; owners?: string[] }
export interface BriefingSummary { id: string; role: string; title: string; lines: string[]; at: number; read: boolean }
export interface RoleSummary { name: string; title: string; state: string; cadence: string }
/** A scheduled job as the phone sees it: its name, kind, time and whether it is paused. Never its command, prompt or files. */
export interface JobSummary { id: string; kind: string; at: string; paused: boolean }
/** A source or output a role may need, and whether it is connected on the computer. Never a token or key. */
export interface ConnectionSummary { name: string; kind: 'source' | 'output'; connected: boolean; usedBy: string[] }
/** One role run: when, what started it, how it ended, how many findings and what it cost. Never its output or reason. */
export interface RunSummary { at: number; role: string; trigger: string; outcome: string; findings: number; spent: number }
/** A project on the computer and whether it runs. Never its command, folder, output or exit message. */
export interface ProjectSummary { name: string; state: string; since: number; exitCode?: number }
/** An open item of the work map: its id, title, state, priority, due day, who holds it and what it waits on. Never its notes. */
export interface WorkSummary { id: string; title: string; status: string; priority: number; due?: string; heldBy?: string; waitsOn: string[]; blocked?: string }
/** One role's spend this month, as `role spend` shows it: totals only, so a wider scope can add them up across workspaces. */
export interface SpendSummary { role: string; month: string; spent: number; budget: number; runs: number; ok: number; failed: number; refused: number }
export interface InboxSummary { version: 1; workspace: string; repo?: string; at: string; spend: SpendSummary[]; items: InboxSummaryItem[]; briefings: BriefingSummary[]; roles: RoleSummary[]; jobs: JobSummary[]; connections: ConnectionSummary[]; runs: RunSummary[]; projects: ProjectSummary[]; work: WorkSummary[] }

const WITHHELD = '(withheld: it looked like it carried a secret)';
/** One line of text: no line breaks or control characters, cut to its limit, and withheld when it has a secret shape. */
export function line(v: unknown, max: number): string {
  const s = String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (secretIn(s)) return WITHHELD;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
const num = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0);
const pick = <T extends readonly string[]>(v: unknown, of: T, fallback: T[number]): T[number] => (of.includes(v as string) ? (v as T[number]) : fallback);
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

/** Rebuilds a summary from what was given, keeping only the known fields in their known shapes. Used on both sides. */
export function sanitizeInbox(raw: unknown): InboxSummary {
  const r = obj(raw);
  if (r.version !== 1) throw new Error('not a version 1 Inbox summary');
  if (typeof r.workspace !== 'string' || !NAME.test(r.workspace)) throw new Error('workspace is not a plain name');
  if (typeof r.at !== 'string' || Number.isNaN(Date.parse(r.at))) throw new Error('at is not a time');
  const out: InboxSummary = {
    version: 1,
    workspace: r.workspace,
    // The origin repository, from which the hub places the summary in its own scope tree; a summary without one sits under the company.
    ...(typeof r.repo === 'string' && REPO.test(r.repo) ? { repo: r.repo } : {}),
    at: new Date(Date.parse(r.at)).toISOString(),
    // Before issue 254's last step a summary had no spend totals; it reads as none.
    spend: list(r.spend).slice(0, 100).map(obj).filter((x) => typeof x.role === 'string' && NAME.test(x.role)).map((x) => ({ role: x.role as string, month: typeof x.month === 'string' && MONTH.test(x.month) ? x.month : '', spent: num(x.spent), budget: num(x.budget), runs: num(x.runs), ok: num(x.ok), failed: num(x.failed), refused: num(x.refused) })),
    items: list(r.items).slice(0, MAX_ITEMS).map(obj).filter((i) => typeof i.id === 'string' && ID.test(i.id) && typeof i.role === 'string' && NAME.test(i.role)).map((i) => {
      const would = i.wouldWrite === undefined ? '' : line(i.wouldWrite, LINE);
      const owners = list(i.owners).filter((o): o is string => typeof o === 'string' && /^[a-z_]{1,40}$/.test(o)).slice(0, 10);
      return { id: i.id as string, kind: pick(i.kind, KINDS, 'notify'), role: i.role as string, title: line(i.title, TITLE), severity: pick(i.severity, SEVERITIES, 'info'), status: pick(i.status, STATES, 'open'), version: num(i.version), createdAt: num(i.createdAt), ...(would ? { wouldWrite: would } : {}), ...(owners.length ? { owners } : {}) };
    }),
    briefings: list(r.briefings).slice(0, MAX_BRIEFINGS).map(obj).filter((b) => typeof b.id === 'string' && ID.test(b.id) && typeof b.role === 'string' && NAME.test(b.role)).map((b) => ({
      id: b.id as string, role: b.role as string, title: line(b.title, TITLE), lines: list(b.lines).slice(0, 3).map((l) => line(l, LINE)), at: num(b.at), read: b.read === true,
    })),
    roles: list(r.roles).slice(0, 100).map(obj).filter((x) => typeof x.name === 'string' && NAME.test(x.name)).map((x) => ({ name: x.name as string, title: line(x.title, TITLE), state: pick(x.state, ROLE_STATES, 'off'), cadence: line(x.cadence, 40) })),
    // A summary from before stage 4 has no jobs; it reads as none.
    jobs: list(r.jobs).slice(0, 100).map(obj).filter((x) => typeof x.id === 'string' && JOB.test(x.id)).map((x) => ({ id: x.id as string, kind: typeof x.kind === 'string' && JOB.test(x.kind) ? x.kind : 'command', at: line(x.at, 40), paused: x.paused === true })),
    // Before stage 5 a summary had no connections or runs; they read as none.
    connections: list(r.connections).slice(0, 50).map(obj).filter((x) => typeof x.name === 'string' && JOB.test(x.name)).map((x) => ({ name: x.name as string, kind: x.kind === 'output' ? 'output' as const : 'source' as const, connected: x.connected === true, usedBy: list(x.usedBy).filter((u): u is string => typeof u === 'string' && NAME.test(u)).slice(0, 30) })),
    runs: list(r.runs).slice(0, MAX_RUNS).map(obj).filter((x) => typeof x.role === 'string' && NAME.test(x.role)).map((x) => ({ at: num(x.at), role: x.role as string, trigger: line(x.trigger, 40), outcome: pick(x.outcome, OUTCOMES, 'failed'), findings: num(x.findings), spent: num(x.spent) })),
    // Before issue 261's last step a summary had no projects or work; they read as none.
    projects: list(r.projects).slice(0, MAX_PROJECTS).map(obj).filter((x) => typeof x.name === 'string' && NAME.test(x.name)).map((x) => ({ name: x.name as string, state: pick(x.state, PROJECT_STATES, 'stopped'), since: num(x.since), ...(typeof x.exitCode === 'number' && Number.isInteger(x.exitCode) ? { exitCode: x.exitCode } : {}) })),
    work: list(r.work).slice(0, MAX_WORK).map(obj).filter((x) => typeof x.id === 'string' && ID.test(x.id)).map((x) => {
      const blocked = x.blocked === undefined ? '' : line(x.blocked, LINE);
      return { id: x.id as string, title: line(x.title, TITLE), status: pick(x.status, WORK_STATES, 'todo'), priority: Math.min(3, Math.floor(num(x.priority))), ...(typeof x.due === 'string' && DAY.test(x.due) ? { due: x.due } : {}), ...(typeof x.heldBy === 'string' && /^[\w.-]{1,40}$/.test(x.heldBy) ? { heldBy: x.heldBy } : {}), waitsOn: list(x.waitsOn).filter((d): d is string => typeof d === 'string' && ID.test(d)).slice(0, 20), ...(blocked ? { blocked } : {}) };
    }),
  };
  const found = secretIn(JSON.stringify(out));
  if (found) throw new Error(`it carries ${found}`);
  return out;
}

/** This workspace's Inbox summary, from the same calls the local web's Inbox, Briefings and Roles pages make. */
export function buildInboxSummary(w: Where, workspace: string, now = Date.now(), repo?: string): InboxSummary {
  const items = inboxEntries(w).map((e) => ({
    id: e.id, kind: e.kind, role: e.role, title: e.title, severity: e.severity, status: e.status, version: e.updatedAt, createdAt: e.createdAt,
    // Only the first line: where approving writes and its title. The lines after it are the body, with the finding's detail and evidence.
    ...(e.wouldWrite[0] ? { wouldWrite: e.wouldWrite[0] } : {}),
    ...(e.owners ? { owners: e.owners } : {}),
  }));
  const briefs = briefings(w, MAX_BRIEFINGS).map((b) => ({ id: b.id, role: b.role, title: b.title, lines: (b.text ?? []).slice(0, 3), at: b.updatedAt, read: b.status === 'read' || b.status === 'done' }));
  const roles = roleRows(w).roles.map((r) => ({ name: r.name, title: r.title, state: r.state, cadence: String(r.cadence) }));
  const jobs = readSchedule(w.root).jobs.map((j) => ({ id: j.id, kind: j.check, at: j.at, paused: j.paused === true }));
  const connections = connectionRows(w).map((c) => ({ name: c.name, kind: c.kind, connected: c.connected, usedBy: c.usedBy }));
  // The run log's own fields only: a failure's reason can quote output, so it stays on the computer.
  const runs = roleRuns(w, MAX_RUNS).map((x) => ({ at: x.at, role: x.role, trigger: x.trigger, outcome: x.outcome, findings: x.findings, spent: x.spent }));
  const spend = roleSpend(w, now).map((x) => ({ role: x.role, month: x.month, spent: x.spent, budget: x.budget, runs: x.runs, ok: x.ok, failed: x.failed, refused: x.refused }));
  return sanitizeInbox({ version: 1, workspace, ...(repo ? { repo } : {}), at: new Date(now).toISOString(), spend, items, briefings: briefs, roles, jobs, connections, runs, projects: projectsOf(w), work: workOf(w.root) });
}

/**
 * Each project and whether it runs, from what the background process last saved. A project saved as running whose
 * process is gone reads as lost, as the terminal shows it. Read only: starting and stopping stay on the computer.
 */
function projectsOf(w: Where): ProjectSummary[] {
  try {
    const paths = workspacePaths(w.root, w.home);
    const saved = readJson<{ entries?: { name?: unknown; kind?: unknown; state?: unknown; pid?: unknown; startedAt?: unknown; exitCode?: unknown }[] }>(paths.state, {}).entries ?? [];
    return discoverProjects(w.root, loadConfig(paths.config)).slice(0, MAX_PROJECTS).map((p) => {
      const e = saved.find((x) => x.name === p.name && x.kind !== 'job');
      const state = typeof e?.state === 'string' ? e.state : 'stopped';
      const gone = state === 'running' && !(typeof e?.pid === 'number' && isAlive(e.pid));
      return { name: p.name, state: gone ? 'lost' : state, since: num(e?.startedAt), ...(state === 'exited' && typeof e?.exitCode === 'number' ? { exitCode: e.exitCode } : {}) };
    });
  } catch { return []; }
}

/** The open items of the work map in their order, as `work list` shows them; claiming and finishing stay on the computer. */
function workOf(root: string): WorkSummary[] {
  try {
    return openItems(storeFor(root, loadOptions(root)).load()).slice(0, MAX_WORK).map((i) => ({
      id: i.id, title: i.title, status: i.status, priority: i.priority, ...(i.due ? { due: i.due } : {}), ...(i.claim ? { heldBy: i.claim.agent } : {}), waitsOn: i.dependsOn, ...(i.blockedReason ? { blocked: i.blockedReason } : {}),
    }));
  } catch { return []; }
}

// The hub's side: one file per person and workspace, readable by the hub's account alone.
const dirFor = (home: string, employee: string): string => join(home, 'hub', 'inbox', employee);

export function storeInbox(home: string, employee: string, s: InboxSummary): string {
  if (!NAME.test(employee)) throw new Error('not an employee id');
  const dir = dirFor(home, employee);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${s.workspace}.json`);
  writeFileSync(`${file}.tmp`, JSON.stringify(s), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
  return file;
}

/** Every workspace Inbox the hub holds for one person, re-read and re-checked; a file that fails the check is skipped. */
export function inboxesOf(home: string, employee: string): InboxSummary[] {
  if (!NAME.test(employee)) return [];
  const dir = dirFor(home, employee);
  if (!existsSync(dir)) return [];
  const out: InboxSummary[] = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    try { out.push(sanitizeInbox(JSON.parse(readFileSync(join(dir, f), 'utf8')))); } catch { /* skipped */ }
  }
  return out;
}
