/**
 * Agent runs: one folder per run holding its record and an ordered event log. The record answers "where is it now";
 * the log answers "what happened", and can be read again after any number so a client that was away misses nothing.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { dataHome, workspacePaths } from '../paths.ts';
import { redact } from '../agentops/failures.ts';
import type { KindDecision, KindSource, TaskKind } from '../routing/kinds.ts';
import { writeJsonAtomic } from '../state.ts';

export const STATES = ['CREATED', 'UNDERSTANDING', 'INSPECTING', 'PLANNING', 'WAITING_FOR_APPROVAL', 'EXECUTING', 'VALIDATING', 'REVIEWING', 'COMPLETED', 'FAILED', 'BLOCKED', 'CANCELLED'] as const;
export type RunState = (typeof STATES)[number];
export const FINAL: readonly RunState[] = ['COMPLETED', 'FAILED', 'CANCELLED'];
export const isFinal = (s: RunState): boolean => FINAL.includes(s);

/** A run only moves forward from CREATED, and nothing leaves a final state. BLOCKED may resume into any working state. */
export function canMove(from: RunState, to: RunState): boolean {
  if (isFinal(from)) return false;
  if (to === 'CREATED') return false;
  return true;
}

export const LIMITS = { text: 2000, list: 200, events: 2000, runs: 50 } as const;
/** Kept for as long as a run's log is capped: the events a person must be able to find again. */
const CRITICAL = new Set(['created', 'state', 'approval', 'error', 'test', 'stage', 'completed']);

export interface RunRecord {
  id: string;
  session: string;
  /** The automation that made this run; absent for a person's own session. */
  job?: string;
  provider: string;
  account: string;
  model?: string;
  /** The folder the agent worked in. */
  dir?: string;
  request: string;
  /** The kind of work, what decided it (a person, the work, the rules, a small model or nothing) and how sure that is. */
  kind?: TaskKind;
  kindSource?: KindSource;
  kindConfidence?: number;
  /** The personal rules the session was told with this run's request, by id. */
  rules?: string[];
  state: RunState;
  activity: string;
  workspace: string;
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  /** The process that runs it; a run whose process is gone is BLOCKED, never left looking alive. */
  pid?: number;
  /** The provider program the run started, so it can be paused, interrupted and ended with its children. */
  childPid?: number;
  paused?: boolean;
  toolCalls: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  costUsd?: number;
  inspected: string[];
  modified: string[];
  commands: string[];
  approvals: { tool: string; decision: 'requested' | 'refused' | 'allowed'; at: number }[];
  errors: string[];
  tests: { command: string; ok: boolean }[];
  report?: string;
  /** What this run changed, counted; the run's folder holds the detail and the patch in `changes.json`. */
  changes?: { files: number; added: number; removed: number };
  /** The agent's own task list as it last wrote it; absent when the request needed none. */
  plan?: { title: string; status: 'pending' | 'in_progress' | 'completed' }[];
  /** The work item this run belongs to; the work map and a run's plan are different things. */
  item?: string;
  /** The last event number written. */
  seq: number;
}

export interface RunEvent {
  /** `<run>:<seq>`: stable, so a client that sees one twice can drop it. */
  id: string;
  run: string;
  session: string;
  seq: number;
  type: string;
  at: number;
  data: Record<string, unknown>;
}

const clip = (t: string, n: number = LIMITS.text): string => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
const safe = (t: string): string => clip(redact(t));
const push = (list: string[], item: string): void => { if (!list.includes(item)) list.push(item); if (list.length > LIMITS.list) list.shift(); };

/** Strings in a payload are redacted and bounded; anything else is dropped to its JSON text. */
function clean(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) out[k] = typeof v === 'string' ? safe(v) : typeof v === 'number' || typeof v === 'boolean' || v === undefined ? v : safe(JSON.stringify(v));
  return out;
}

export function alive(pid: number | undefined): boolean {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** The time in the newest run's name made by this process. */
let madeAt = 0;

export class RunStore {
  readonly dir: string;
  readonly workspace: string;
  readonly root: string;
  constructor(root: string, home: string = dataHome()) {
    this.root = root;
    const paths = workspacePaths(root, home);
    this.dir = join(paths.dir, 'agent-runs');
    this.workspace = paths.id;
  }

  private folder(id: string): string { return join(this.dir, id); }

  create(o: { session: string; job?: string; provider: string; account: string; model?: string; dir?: string; request: string; pid?: number; rules?: string[]; decided?: KindDecision }): RunRecord {
    // A later run always has a later name, also within one millisecond: `latest` goes by the names.
    madeAt = Math.max(Date.now(), madeAt + 1);
    const id = `r-${madeAt.toString(36)}${randomBytes(2).toString('hex')}`;
    const now = Date.now();
    const rec: RunRecord = {
      id, session: o.session, ...(o.job ? { job: o.job } : {}), provider: o.provider, account: o.account, ...(o.model ? { model: o.model } : {}), ...(o.dir ? { dir: o.dir } : {}), request: safe(o.request), ...(o.decided ? { kind: o.decided.kind, kindSource: o.decided.source, kindConfidence: o.decided.confidence } : {}),
      state: 'CREATED', activity: 'created', workspace: this.workspace, startedAt: now, updatedAt: now, ...(o.pid ? { pid: o.pid } : {}), ...(o.rules?.length ? { rules: o.rules } : {}),
      toolCalls: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, inspected: [], modified: [], commands: [], approvals: [], errors: [], tests: [], seq: 0,
    };
    mkdirSync(this.folder(id), { recursive: true });
    this.write(rec);
    this.event(id, 'created', { session: o.session, provider: o.provider, account: o.account, ...(o.decided ? { kind: o.decided.kind, why: o.decided.why } : {}) });
    this.prune();
    return this.get(id)!;
  }

  private write(rec: RunRecord): void { writeJsonAtomic(join(this.folder(rec.id), 'record.json'), rec); }

  get(id: string): RunRecord | undefined {
    try { return JSON.parse(readFileSync(join(this.folder(id), 'record.json'), 'utf8')) as RunRecord; } catch { return undefined; }
  }

  /** Newest first. A run whose process is gone is marked BLOCKED here, so every reader sees the same answer. */
  list(): RunRecord[] {
    if (!existsSync(this.dir)) return [];
    const out: RunRecord[] = [];
    for (const name of readdirSync(this.dir)) { const r = this.reconcile(name); if (r) out.push(r); }
    return out.sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id));
  }

  /** The newest run of a session, or undefined; one directory read, then only as many records as it takes to find it. */
  latest(session: string): RunRecord | undefined {
    if (!existsSync(this.dir)) return undefined;
    for (const name of readdirSync(this.dir).sort().reverse()) { const r = this.reconcile(name); if (r?.session === session) return r; }
    return undefined;
  }

  private reconcile(id: string): RunRecord | undefined {
    const rec = this.get(id);
    if (!rec) return undefined;
    if (!isFinal(rec.state) && rec.state !== 'BLOCKED' && rec.pid && !alive(rec.pid)) return this.move(id, 'BLOCKED', 'its process is gone', { error: 'the process running this run ended without finishing it' }) ?? rec;
    return rec;
  }

  /** Records a change of state; an invalid one is refused and returns undefined. */
  move(id: string, to: RunState, activity?: string, extra: { error?: string } = {}): RunRecord | undefined {
    const rec = this.get(id);
    if (!rec || !canMove(rec.state, to)) return undefined;
    const now = Date.now();
    const from = rec.state;
    rec.state = to;
    rec.activity = activity ? safe(activity) : to.toLowerCase().replace(/_/g, ' ');
    rec.updatedAt = now;
    if (isFinal(to) || to === 'BLOCKED') rec.endedAt = now; else delete rec.endedAt;
    if (extra.error) push(rec.errors, safe(extra.error));
    this.write(rec);
    this.event(id, 'state', { from, to, activity: rec.activity });
    if (extra.error) this.event(id, 'error', { text: extra.error });
    return this.get(id);
  }

  /** Sets facts that are not events: the provider's process, whether it is paused, the work item it belongs to, and what it changed. */
  patch(id: string, change: Partial<Pick<RunRecord, 'kind' | 'childPid' | 'paused' | 'item' | 'changes' | 'account' | 'costUsd'>>): RunRecord | undefined {
    const rec = this.get(id);
    if (!rec) return undefined;
    Object.assign(rec, change);
    if (change.paused === false) delete rec.paused;
    rec.updatedAt = Date.now();
    this.write(rec);
    return rec;
  }

  /** Who asked for each control action, and what came of it. */
  audit(id: string, entry: { who: string; action: string; result: string; detail?: string }): void {
    appendFileSync(join(this.folder(id), 'control.jsonl'), `${JSON.stringify({ at: Date.now(), ...entry, ...(entry.detail ? { detail: safe(entry.detail) } : {}) })}\n`);
  }

  auditLog(id: string): { at: number; who: string; action: string; result: string; detail?: string }[] {
    try { return readFileSync(join(this.folder(id), 'control.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
  }

  /** Same state, new activity text: a phase update. */
  activity(id: string, text: string): void {
    const rec = this.get(id);
    if (!rec || isFinal(rec.state)) return;
    rec.activity = safe(text);
    rec.updatedAt = Date.now();
    this.write(rec);
  }

  /** Updates the record's facts for an event, then appends it. */
  note(id: string, type: 'plan' | 'tool' | 'tool-end' | 'command' | 'file' | 'approval' | 'test' | 'usage' | 'error' | 'session', data: Record<string, unknown>): void {
    const rec = this.get(id);
    if (!rec || isFinal(rec.state)) return;
    const s = (k: string): string => safe(String(data[k] ?? ''));
    if (type === 'plan') {
      const next = (data.tasks as NonNullable<RunRecord['plan']>).map((t) => ({ title: safe(t.title), status: t.status }));
      const had = new Map((rec.plan ?? []).map((t) => [t.title, t.status]));
      const changes = [
        ...next.filter((t) => !had.has(t.title)).map((t) => `added '${t.title}'`),
        ...next.filter((t) => had.has(t.title) && had.get(t.title) !== t.status).map((t) => `'${t.title}' is now ${t.status}`),
        ...[...had.keys()].filter((t) => !next.some((x) => x.title === t)).map((t) => `removed '${t}'`),
      ];
      rec.plan = next;
      data = { tasks: next.length, changed: changes.join('; ') || 'nothing' };
    }
    // A sub-agent's calls are its own; the run's count is the calls it made itself, as before.
    if (type === 'tool' && data.sub !== true) rec.toolCalls += 1;
    if (type === 'command') push(rec.commands, s('command'));
    if (type === 'file') push(data.write ? rec.modified : rec.inspected, s('path'));
    if (type === 'approval') rec.approvals.push({ tool: s('tool'), decision: data.decision as 'requested' | 'refused' | 'allowed', at: Date.now() });
    if (type === 'test') { rec.tests.push({ command: s('command'), ok: data.ok === true }); if (rec.tests.length > LIMITS.list) rec.tests.shift(); }
    if (type === 'error') push(rec.errors, s('text'));
    if (type === 'session' && typeof data.model === 'string') rec.model = safe(data.model);
    if (type === 'usage') {
      for (const k of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) rec.tokens[k] += Number(data[k]) || 0;
      if (typeof data.costUsd === 'number') rec.costUsd = (rec.costUsd ?? 0) + data.costUsd;
    }
    rec.updatedAt = Date.now();
    this.write(rec);
    this.event(id, type, data);
  }

  /** Ends the run. A cancelled run stays cancelled, whatever the process reports afterwards. */
  finish(id: string, ok: boolean, report: string, blocked: boolean): RunRecord | undefined {
    const rec = this.get(id);
    if (!rec || isFinal(rec.state)) return rec;
    rec.report = safe(report);
    this.write(rec);
    const to: RunState = blocked ? 'BLOCKED' : ok ? 'COMPLETED' : 'FAILED';
    const done = this.move(id, to, blocked ? 'a tool was refused' : ok ? 'done' : 'failed');
    if (done) this.event(id, 'completed', { state: to, ...(blocked ? { reason: 'a tool was refused' } : {}) });
    return this.get(id);
  }

  cancel(id: string): RunRecord | undefined { return this.move(id, 'CANCELLED', 'cancelled'); }

  /** Cancels every unfinished run of a session; used when the person stops it. */
  cancelSession(session: string): number {
    let n = 0;
    for (const r of this.list()) if (r.session === session && !isFinal(r.state) && this.cancel(r.id)) n += 1;
    return n;
  }

  /**
   * Appends an event with the next number. Once a log is at its cap only critical events are added, so a long run
   * cannot grow without bound and still keeps its states, approvals, errors and results.
   */
  event(id: string, type: string, data: Record<string, unknown> = {}): RunEvent | undefined {
    const rec = this.get(id);
    if (!rec) return undefined;
    if (rec.seq >= LIMITS.events && !CRITICAL.has(type)) return undefined;
    rec.seq += 1;
    const e: RunEvent = { id: `${id}:${rec.seq}`, run: id, session: rec.session, seq: rec.seq, type, at: Date.now(), data: clean(data) };
    appendFileSync(join(this.folder(id), 'events.jsonl'), `${JSON.stringify(e)}\n`);
    this.write(rec);
    return e;
  }

  /** Events after a sequence number, oldest first. */
  events(id: string, after = 0, limit = 500): RunEvent[] {
    let text: string;
    try { text = readFileSync(join(this.folder(id), 'events.jsonl'), 'utf8'); } catch { return []; }
    const out: RunEvent[] = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      try { const e = JSON.parse(line) as RunEvent; if (e.seq > after) out.push(e); } catch { /* a torn last line is not an event yet */ }
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Keeps the newest runs; unfinished ones are never removed. */
  private prune(): void {
    if (!existsSync(this.dir)) return;
    const all = readdirSync(this.dir).map((n) => this.get(n)).filter((r): r is RunRecord => !!r).sort((a, b) => b.startedAt - a.startedAt);
    for (const r of all.slice(LIMITS.runs)) if (isFinal(r.state)) rmSync(this.folder(r.id), { recursive: true, force: true });
  }
}
