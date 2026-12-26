/**
 * A run's timeline and tool calls, read from its recorded events. Only what was recorded is shown: a tool's name and
 * argument always; whether it failed, how long it took and what it gave back only for providers that send a result for
 * each call (bounded, with secrets removed); a sub-agent's calls only for providers that mark them. What was not
 * recorded is said so and never filled in.
 */
import type { RunEvent, RunRecord, RunState } from './store.ts';
import { isFinal } from './store.ts';

export type Group = 'understanding' | 'investigation' | 'planning' | 'execution' | 'validation' | 'completion' | 'waiting';

const GROUP: Partial<Record<RunState, Group>> = {
  CREATED: 'understanding', UNDERSTANDING: 'understanding', INSPECTING: 'investigation', PLANNING: 'planning', EXECUTING: 'execution',
  VALIDATING: 'validation', REVIEWING: 'validation', WAITING_FOR_APPROVAL: 'waiting', BLOCKED: 'waiting',
  COMPLETED: 'completion', FAILED: 'completion', CANCELLED: 'completion',
};

export interface ToolCall { n: number; seq: number; at: number; id?: string; endedAt?: number; ok?: boolean; output?: string; /** The call whose sub-agent made this one. */ parent?: number; name: string; detail: string; phase: Group; touched: { type: 'file' | 'command'; text: string; write?: boolean }[] }
export interface Phase { group: Group; state: RunState; from: number; to?: number; running: boolean; tools: ToolCall[]; notes: string[] }

/** The phases in order, each with its tools, from the `state` events (the first phase starts when the run was created). */
export function timeline(run: RunRecord, events: readonly RunEvent[]): Phase[] {
  const phases: Phase[] = [];
  const open = (state: RunState, at: number): Phase => {
    const last = phases.at(-1);
    if (last) last.to = at;
    const p: Phase = { group: GROUP[state] ?? 'execution', state, from: at, running: false, tools: [], notes: [] };
    phases.push(p);
    return p;
  };
  open('CREATED', run.startedAt);
  let n = 0;
  for (const e of events) {
    const cur = phases.at(-1)!;
    if (e.type === 'state') open(e.data.to as RunState, e.at);
    else if (e.type === 'tool') {
      // A sub-agent's call belongs to the call that started it, which is found by the provider's own id; without one it
      // still shows as a sub-agent's, under no parent, and never as the run's own.
      const parent = e.data.sub === true ? phases.flatMap((p) => p.tools).find((t) => t.id !== undefined && t.id === String(e.data.parent ?? '')) : undefined;
      cur.tools.push({ n: ++n, seq: e.seq, at: e.at, ...(e.data.id ? { id: String(e.data.id) } : {}), ...(e.data.sub === true ? { parent: parent?.n ?? 0 } : {}), name: String(e.data.name ?? ''), detail: String(e.data.detail ?? ''), phase: cur.group, touched: [] });
    }
    else if (e.type === 'tool-end') {
      // Matched by the provider's own id, so a result is never attached to the wrong call; one with no known call is dropped.
      const call = phases.flatMap((p) => p.tools).find((t) => t.id === String(e.data.id ?? '') && t.endedAt === undefined);
      if (call) { call.endedAt = e.at; call.ok = e.data.ok === true; if (typeof e.data.output === 'string' && e.data.output) call.output = e.data.output; }
    } else if ((e.type === 'file' || e.type === 'command') && cur.tools.at(-1) && e.seq === cur.tools.at(-1)!.seq + 1 + cur.tools.at(-1)!.touched.length) {
      cur.tools.at(-1)!.touched.push(e.type === 'file' ? { type: 'file', text: String(e.data.path ?? ''), write: e.data.write === true } : { type: 'command', text: String(e.data.command ?? '') });
    } else if (e.type === 'subagent') {
      cur.notes.push(`sub-agent ${String(e.data.name ?? '')} on ${String(e.data.model ?? '')}: ${String(e.data.why ?? '')}`);
    } else if (e.type === 'stage') {
      // A staged request's stage (plan, implement, review): how it ended, on which account and model.
      const d = e.data;
      cur.notes.push(`stage ${String(d.stage ?? '')} ${d.ok ? 'done' : 'failed'}${d.model ? ` with ${String(d.model)}` : ''}${d.account ? ` on ${String(d.account)}` : ''}${d.note ? `: ${String(d.note)}` : ''}`);
    } else if (e.type === 'error' || e.type === 'approval' || e.type === 'test') {
      cur.notes.push(e.type === 'error' ? `error: ${String(e.data.text ?? '')}` : e.type === 'approval' ? `approval: ${String(e.data.tool ?? '')} ${String(e.data.decision ?? '')}` : `test ${e.data.ok ? 'passed' : 'FAILED'}: ${String(e.data.command ?? '')}`);
    }
  }
  const last = phases.at(-1)!;
  if (isFinal(run.state) && run.endedAt) last.to = run.endedAt;
  else last.running = run.state !== 'BLOCKED' && !isFinal(run.state);
  return phases;
}

const secs = (ms: number): string => (ms < 1000 ? '<1s' : ms < 90_000 ? `${Math.round(ms / 1000)}s` : `${Math.round(ms / 60_000)}m`);
const clock = (t: number): string => new Date(t).toISOString().slice(11, 19);

/** The timeline as rows of text: phase, time, duration, status, then its tools indented. */
export function timelineLines(run: RunRecord, events: readonly RunEvent[], now = Date.now()): string[] {
  const out: string[] = [`${run.id}  ${run.state}  ${run.activity}`, 'a tool\'s result, duration and output, and a sub-agent\'s calls, are recorded only for the providers that send them; open one call with onecrew runs tool'];
  const phases = timeline(run, events);
  const all = phases.flatMap((x) => x.tools);
  for (const p of phases) {
    const end = p.to ?? (p.running ? now : p.from);
    out.push(`${clock(p.from)}  ${p.group.padEnd(13)} ${p.state.padEnd(20)} ${secs(end - p.from).padStart(5)}  ${p.running ? 'running' : p.to ? 'ended' : 'stopped here'}`);
    // A sub-agent's calls are folded into the call that started it, as a count; `runs tool` lists them.
    for (const t of p.tools.filter((x) => x.parent === undefined || x.parent === 0)) {
      const subs = all.filter((x) => x.parent === t.n).length;
      out.push(`           #${t.n} ${t.parent === 0 ? 'sub-agent: ' : ''}${t.name}${t.detail ? `  ${t.detail.slice(0, 70)}` : ''}${t.endedAt === undefined ? '' : `  ${secs(t.endedAt - t.at)} ${t.ok ? 'ok' : 'FAILED'}`}${subs ? `  (its sub-agent made ${subs} call${subs === 1 ? '' : 's'})` : ''}`);
    }
    for (const note of p.notes) out.push(`           ${note}`);
  }
  return out;
}

/** The same call made again after it failed, in both directions. A call whose result is unknown is never called a retry. */
function attempts(all: readonly ToolCall[], t: ToolCall): string[] {
  const same = all.filter((x) => x.name === t.name && x.detail === t.detail && x.parent === t.parent);
  const before = same.filter((x) => x.n < t.n && x.ok === false), after = t.ok === false ? same.find((x) => x.n > t.n) : undefined;
  return [...(before.length ? [`retry: attempt ${before.length + 1}, after ${before.map((x) => `#${x.n}`).join(', ')} failed`] : []), ...(after ? [`tried again as #${after.n}`] : [])];
}

/** One tool call in full: what was recorded, and what was not. */
export function toolLines(run: RunRecord, events: readonly RunEvent[], n: number): string[] | undefined {
  const all = timeline(run, events).flatMap((p) => p.tools);
  const t = all.find((x) => x.n === n);
  if (!t) return undefined;
  const subs = all.filter((x) => x.parent === t.n);
  const next = events.find((e) => e.seq > t.seq && e.type === 'tool' || e.seq > t.seq && e.type === 'state');
  return [
    `tool #${t.n}: ${t.name}`,
    `run ${run.id} · phase ${t.phase} · started ${clock(t.at)}`,
    `argument: ${t.detail || '(none recorded)'}`,
    `environment: ${run.provider} on ${run.account}${run.model ? `, ${run.model}` : ''}`,
    `working directory: ${run.dir ?? 'not recorded for this run'}`,
    ...attempts(all, t),
    ...t.touched.map((x) => (x.type === 'file' ? `${x.write ? 'changed' : 'read'} file: ${x.text}` : `ran command: ${x.text}`)),
    `next recorded event: ${next ? `${next.type} at ${clock(next.at)}` : 'none yet'}`,
    t.endedAt === undefined ? 'result and duration: not recorded for this call (the provider sent none, or it has not finished)' : `result: ${t.ok ? 'succeeded' : 'FAILED'} · duration ${secs(t.endedAt - t.at)} · ended ${clock(t.endedAt)}`,
    ...(t.parent ? [`made by the sub-agent of tool #${t.parent}`] : t.parent === 0 ? ['made by a sub-agent whose starting call was not recorded'] : []),
    ...(subs.length ? [`its sub-agent's calls (${subs.length}):`, ...subs.map((x) => `  #${x.n} ${x.name}${x.detail ? `  ${x.detail.slice(0, 70)}` : ''}${x.endedAt === undefined ? '' : `  ${x.ok ? 'ok' : 'FAILED'}`}`)] : []),
    ...(t.output === undefined ? ['output: not recorded for this call'] : ['output (secrets removed, at most 2000 characters):', ...t.output.split('\n').map((l) => `  ${l}`)]),
    `made: ${t.touched.some((x) => x.type === 'file' && x.write) ? t.touched.filter((x) => x.type === 'file' && x.write).map((x) => x.text).join(', ') : 'no file recorded'}`,
  ];
}
