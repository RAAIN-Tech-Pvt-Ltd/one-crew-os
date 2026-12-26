/** Turns what a provider turn reports into run records; one place decides which tool means which phase. */
import type { PaneEvent } from '../agentpane/adapters.ts';
import { isFinal, type RunState, type RunStore } from './store.ts';
import { shareRuns } from './team.ts';

const READ = /^(read|grep|glob|ls|notebookread|websearch|webfetch|search|find|list|view|open)/i;
const WRITE = /^(edit|write|multiedit|notebookedit|apply_patch|patch|create|replace)/i;
const SHELL = /^(bash|shell|exec|run|command|powershell)/i;
const PLAN = /^(todowrite|exitplanmode|plan|task)/i;

export function phaseOf(tool: string): RunState {
  if (WRITE.test(tool) || SHELL.test(tool)) return 'EXECUTING';
  if (PLAN.test(tool)) return 'PLANNING';
  if (READ.test(tool)) return 'INSPECTING';
  return 'EXECUTING';
}

/** What a run is held to while it works, the most tool calls and the percent at which to warn, and what it says of its sub-agents. */
export interface RunLimits { toolCalls?: number; warnPercent?: number; /** What to record for a sub-agent the run started: the model it ran on, and why. */ subagent?: (name: string, asked?: string) => { name: string; model: string; why: string } }

/**
 * Records one event for a run. A failure to record is reported once through `warn`, and never stops the turn.
 * With a tool-call limit, every call counts, a sub-agent's too: the person is warned once as the limit is approached,
 * and the call past the limit stops the run (`stopped` says why; the caller ends the process).
 */
export class RunRecorder {
  blocked = false;
  report = '';
  /** Why the run was stopped by its own limit; unset while it is within its limits. */
  stopped: string | undefined;
  private warned = false;
  private limitWarned = false;
  private calls = 0;
  readonly store: RunStore;
  readonly id: string;
  private warn: (t: string) => void;
  private limits: RunLimits;
  constructor(store: RunStore, id: string, warn: (t: string) => void, limits: RunLimits = {}) { this.store = store; this.id = id; this.warn = warn; this.limits = limits; }

  private count(): void {
    const max = this.limits.toolCalls;
    if (max === undefined || this.stopped) return;
    this.calls += 1;
    if (this.calls > max) {
      this.stopped = `the run tool-call limit of ${max} is reached, so the run was stopped at call ${this.calls}; change it with onecrew usage budget --run-tool-calls`;
      this.warn(`! ${this.stopped}`);
      return;
    }
    const at = Math.ceil((max * (this.limits.warnPercent ?? 80)) / 100);
    if (!this.limitWarned && this.calls >= at) { this.limitWarned = true; this.warn(`warning: ${this.calls} of the ${max} tool calls this run may make are used`); }
  }

  private guard(f: () => void): void {
    try { f(); } catch (err) { if (!this.warned) { this.warned = true; this.warn(`! this run could not be recorded: ${(err as Error).message}`); } }
  }

  private phase(to: RunState): void {
    const now = this.store.get(this.id);
    if (now && now.state !== to && !isFinal(now.state)) this.store.move(this.id, to);
  }

  attach(pid: number | undefined): void { if (pid) this.guard(() => { this.store.patch(this.id, { childPid: pid }); }); }

  start(): void { this.guard(() => this.phase('UNDERSTANDING')); }

  on(e: PaneEvent): void {
    this.guard(() => {
      if (e.kind === 'session') { this.store.note(this.id, 'session', { id: e.id, ...(e.model ? { model: e.model } : {}) }); return; }
      if (e.kind === 'tool') {
        this.count();
        // A sub-agent's call is kept under the call that started it; it moves no phase and touches no file list.
        if (e.sub) { this.store.note(this.id, 'tool', { name: e.name, detail: e.detail, sub: true, ...(e.id ? { id: e.id } : {}), ...(e.parent ? { parent: e.parent } : {}) }); return; }
        this.phase(phaseOf(e.name));
        this.store.note(this.id, 'tool', { name: e.name, detail: e.detail, ...(e.id ? { id: e.id } : {}) });
        if (WRITE.test(e.name) && e.detail) this.store.note(this.id, 'file', { path: e.detail, write: true });
        else if (SHELL.test(e.name) && e.detail) this.store.note(this.id, 'command', { command: e.detail });
        else if (READ.test(e.name) && e.detail) this.store.note(this.id, 'file', { path: e.detail, write: false });
        return;
      }
      if (e.kind === 'subagent') { if (this.limits.subagent) this.store.event(this.id, 'subagent', { ...this.limits.subagent(e.name, e.model) }); return; }
      if (e.kind === 'tool-end') { this.store.note(this.id, 'tool-end', { id: e.id, ok: e.ok, ...(e.output ? { output: e.output } : {}) }); return; }
      if (e.kind === 'plan') { if (!e.sub && e.tasks.length) this.store.note(this.id, 'plan', { tasks: e.tasks }); return; }
      if (e.kind === 'text') { if (!e.sub) this.report = e.text; return; }
      if (e.kind === 'denied') { this.blocked = true; this.store.note(this.id, 'approval', { tool: e.tool, decision: 'refused' }); return; }
      if (e.kind === 'usage') { this.store.note(this.id, 'usage', { input: e.input, output: e.output, cacheRead: e.cacheRead, cacheWrite: e.cacheWrite, ...(e.costUsd === undefined ? {} : { costUsd: e.costUsd }) }); return; }
      if (e.kind === 'error') { this.store.note(this.id, 'error', { text: e.text }); return; }
    });
  }

  test(command: string, ok: boolean): void {
    this.guard(() => { this.phase('VALIDATING'); this.store.note(this.id, 'test', { command, ok }); });
  }

  end(ok: boolean): void {
    this.guard(() => {
      if (this.stopped) this.store.note(this.id, 'error', { text: this.stopped });
      this.store.finish(this.id, ok && !this.stopped, this.report, this.blocked);
      shareRuns(this.store.root, this.store);
    });
  }

  /** True once the run was cancelled from outside or stopped by its own limit; the caller ends the process. */
  cancelled(): boolean { return !!this.stopped || this.store.get(this.id)?.state === 'CANCELLED'; }
}
