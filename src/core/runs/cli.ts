/** `onecrew runs [list|show|changes|plan|link|timeline|tool|events|cancel]`: the agent runs of this workspace, as the engine recorded them. */
import { RunStore, isFinal, type RunRecord } from './store.ts';
import { timelineLines, toolLines } from './timeline.ts';
import { ACTIONS, control, type Action, type LifecycleDeps } from './lifecycle.ts';
import { runToOtlp, sendOtlp } from './otlp.ts';
import { filterRuns, runsSummary, RUN_GROUPS } from './api.ts';
import { patchFor, renderChanges, type ChangeSet } from '../changes.ts';
import { verificationLine } from './verification.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PlatformCall } from '../schedule/platform.ts';
import { VERSION } from '../daemon/supervisor.ts';
import { agentWorkKept, shareRuns, teamLines, teamWork } from './team.ts';

export interface RunsIo { out: (t: string) => void; store: RunStore; start?: LifecycleDeps['start']; /** Whether the work map holds this item; absent where it cannot be asked. */ hasItem?: (id: string) => boolean; /** The account's part of our platform; this computer's sign-in when absent. */ platform?: PlatformCall }

const KIND_FROM = { person: 'you said so', work: 'the work says so', rules: 'from the words of the request', model: 'a small model read the request', default: 'nothing said otherwise' } as const;
const MARK = { pending: '[ ]', in_progress: '[>]', completed: '[x]' } as const;

/** The agent's task list: the active task first, then what remains, then what is done. */
/** Tokens with the cached part apart, and the cost named for what it is: the CLI's own figure, an estimate, or not reported. */
export function usageLine(r: RunRecord): string {
  const t = r.tokens;
  const cost = r.costUsd === undefined ? 'cost not reported' : `cost $${r.costUsd.toFixed(4)}, the provider's own figure, an estimate`;
  return `tools ${r.toolCalls} · tokens in ${t.input} out ${t.output} (cached: ${t.cacheRead} read, ${t.cacheWrite} written) · ${cost}`;
}

export function planLines(r: RunRecord): string[] {
  if (!r.plan?.length) return [`${r.id} has no plan recorded: the request needed none, or the provider keeps no task list`];
  const done = r.plan.filter((t) => t.status === 'completed').length;
  const active = r.plan.find((t) => t.status === 'in_progress');
  return [`${r.id}  ${done} of ${r.plan.length} tasks done${r.item ? `  ·  work item ${r.item}` : ''}`, `active: ${active ? active.title : 'none'}`, ...r.plan.map((t) => `${MARK[t.status]} ${t.title}`)];
}

const ago = (t: number): string => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`; };
const line = (r: RunRecord): string => `${r.id}  ${r.state.padEnd(20)} ${r.provider.padEnd(8)} ${r.session.padEnd(5)} ${ago(r.startedAt).padStart(5)}  ${r.request.split('\n')[0]!.slice(0, 50)}`;

export async function runsCommand(args: string[], io: RunsIo): Promise<number> {
  const json = args.includes('--json');
  const follow = args.includes('--follow');
  const flag = (name: string): string | undefined => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const after = Number(flag('--after') ?? 0);
  const endpoint = flag('--endpoint');
  const outFile = flag('--out');
  const state = flag('--state');
  const words = flag('--q');
  const onlyFile = flag('--file');
  const skip = new Set(['--json', '--follow', '--after', flag('--after'), '--endpoint', endpoint, '--out', outFile, '--state', state, '--q', words, '--file', onlyFile]);
  const [sub = 'list', id] = args.filter((a) => !skip.has(a));
  const find = (): RunRecord | undefined => (id === 'last' ? io.store.list()[0] : id ? io.store.get(id) : undefined);

  if (sub === 'list') {
    const everything = io.store.list();
    let all: RunRecord[];
    try { all = filterRuns(everything, state ?? '', words ?? ''); } catch (e) { io.out((e as Error).message); return 2; }
    const counts = runsSummary(everything);
    if (json) { io.out(JSON.stringify({ summary: counts, runs: all }, null, 2)); return 0; }
    const filtered = Boolean(state || words);
    io.out([RUN_GROUPS.map((g) => `${counts[g]} ${g}`).join(' · '), all.length ? all.map(line).join('\n') : filtered ? 'no run matches' : 'no agent runs recorded yet'].join('\n'));
    return 0;
  }
  if (sub === 'platform') {
    const { platformRuns } = await import('../schedule/platform.ts');
    return platformRuns({ out: io.out, json, ...(io.platform ? { call: io.platform } : {}) });
  }
  if (sub === 'share') {
    if (!agentWorkKept(io.store.root)) { io.out(teamLines(teamWork(io.store.root)).at(-1)!); return 1; }
    const n = shareRuns(io.store.root, io.store);
    io.out(n ? `${n} ${n === 1 ? 'run' : 'runs'} added to the company's record` : 'Nothing new: every finished run is in the company\'s record');
    return 0;
  }
  if (sub === 'team') {
    const days = Number(flag('--days') ?? 30);
    if (!(Number.isInteger(days) && days >= 1 && days <= 366)) { io.out('--days takes a number from 1 to 366'); return 2; }
    const w = teamWork(io.store.root, days);
    io.out(json ? JSON.stringify(w, null, 2) : teamLines(w).join('\n'));
    return 0;
  }
  if (sub === 'show' || sub === 'changes' || sub === 'events' || sub === 'cancel' || sub === 'observe' || sub === 'audit' || sub === 'plan' || sub === 'link' || sub === 'timeline' || sub === 'tool' || sub === 'export' || ACTIONS.includes(sub as Action)) {
    if (!id) { io.out(`usage: onecrew runs ${sub} <run|last>`); return 2; }
    const r = find();
    if (!r) { io.out(`no run ${id}`); return 1; }
    if (sub === 'plan') { io.out(json ? JSON.stringify({ item: r.item, plan: r.plan ?? [] }, null, 2) : planLines(r).join('\n')); return 0; }
    if (sub === 'link') {
      const item = args.filter((a) => !skip.has(a))[2];
      if (!item || !/^[\w.-]{1,40}$/.test(item)) { io.out('usage: onecrew runs link <run|last> <work item>'); return 2; }
      if (io.hasItem && !io.hasItem(item)) { io.out(`no work item ${item}; onecrew work list names them`); return 1; }
      io.store.patch(r.id, { item });
      io.out(`${r.id} is linked to ${item}`);
      return 0;
    }
    if (sub === 'export') {
      const traces = runToOtlp(io.store.get(r.id)!, io.store.events(r.id, 0, 100_000), VERSION);
      if (endpoint) {
        try { await sendOtlp(endpoint, traces); } catch (e) { io.out(`export to ${endpoint} failed: ${(e as Error).message}`); return 1; }
        io.out(`sent ${r.id} to ${endpoint} as one OpenTelemetry trace`);
      } else if (outFile) {
        writeFileSync(outFile, JSON.stringify(traces, null, 2) + '\n');
        io.out(`wrote ${r.id} as an OpenTelemetry trace to ${outFile}`);
      } else io.out(JSON.stringify(traces, null, 2));
      return 0;
    }
    if (sub === 'timeline') { io.out(timelineLines(io.store.get(r.id)!, io.store.events(r.id, 0, 100_000)).join('\n')); return 0; }
    if (sub === 'tool') {
      const n = Number(args.filter((a) => !skip.has(a))[2]);
      const lines = Number.isInteger(n) && n > 0 ? toolLines(io.store.get(r.id)!, io.store.events(r.id, 0, 100_000), n) : undefined;
      if (!lines) { io.out(`usage: onecrew runs tool <run|last> <number>   (the numbers are in: runs timeline ${r.id})`); return 2; }
      io.out(lines.join('\n'));
      return 0;
    }
    if (sub === 'changes') {
      const file = join(io.store.dir, r.id, 'changes.json');
      let set: ChangeSet | undefined;
      try { set = JSON.parse(readFileSync(file, 'utf8')) as ChangeSet; } catch { set = undefined; }
      if (!set) { io.out(`${r.id} recorded no changes: the folder is not a git repository, or the run changed nothing`); return 1; }
      if (onlyFile) {
        const part = patchFor(set, onlyFile);
        if (part) { io.out(part.trimEnd()); return 0; }
        const want = onlyFile.replace(/\\/g, '/').replace(/^\.\//, '');
        const known = set.files.some((f) => f.path === want || f.oldPath === want);
        io.out(known ? `${onlyFile} has no diff in ${r.id}'s patch: it is binary, or the patch was cut at 1 MiB` : `${r.id} did not change ${onlyFile}; runs changes ${r.id} lists what it did`);
        return 1;
      }
      io.out(json ? JSON.stringify(set, null, 2) : renderChanges(set).join('\n'));
      return 0;
    }
    if (sub === 'audit') {
      const log = io.store.auditLog(r.id);
      io.out(json ? JSON.stringify(log, null, 2) : log.map((a) => `${new Date(a.at).toISOString().slice(0, 19)}Z  ${a.who}  ${a.action}  ${a.result}${a.detail ? `  ${a.detail}` : ''}`).join('\n') || 'no control actions recorded');
      return 0;
    }
    if (ACTIONS.includes(sub as Action)) {
      const text = args.filter((a) => !skip.has(a)).slice(2).join(' ');
      const o = await control({ store: io.store, ...(io.start ? { start: io.start } : {}) }, sub as Action, r, text);
      io.out(json ? JSON.stringify(o) : `${o.result}: ${o.message}`);
      return o.result === 'done' ? 0 : o.result === 'unsupported' ? 3 : 1;
    }
    if (sub === 'observe') {
      const o = io.store.get(r.id)!;
      io.out(`${o.id}  ${o.state}${o.paused ? ' (paused)' : ''}  ${o.activity}\nlast: ${io.store.events(o.id, Math.max(0, o.seq - 5)).map((e) => `${e.type} ${Object.values(e.data).join(' ')}`.slice(0, 100)).join('\n      ')}\nerror: ${o.errors.at(-1) ?? 'none'}`);
      return 0;
    }
    if (sub === 'cancel') {
      if (isFinal(r.state)) { io.out(`${r.id} already ${r.state}; nothing to cancel`); return 1; }
      io.store.cancel(r.id);
      io.out(`${r.id} CANCELLED`);
      return 0;
    }
    if (sub === 'show') {
      if (json) { io.out(JSON.stringify(io.store.get(r.id), null, 2)); return 0; }
      io.out([
        `${r.id}  ${r.state}  (${r.activity})`,
        `${r.job ? `automation ${r.job}` : `session ${r.session}`} · ${r.provider}/${r.account}${r.model ? ` · ${r.model}` : ''} · started ${ago(r.startedAt)} ago${r.endedAt ? ` · ran ${Math.round((r.endedAt - r.startedAt) / 1000)}s` : ''}`,
        `request: ${r.request.split('\n')[0]}`,
        ...(r.kind ? [`kind ${r.kind}${r.kindSource ? ` · ${KIND_FROM[r.kindSource]} · ${Math.round((r.kindConfidence ?? 0) * 100)}% sure` : ''}`] : []),
        usageLine(r),
        `inspected ${r.inspected.length} · modified ${r.modified.length}${r.modified.length ? `: ${r.modified.slice(0, 5).join(', ')}` : ''} · commands ${r.commands.length}`,
        ...(r.changes ? [`changed ${r.changes.files} file(s) +${r.changes.added} -${r.changes.removed} · detail: runs changes ${r.id}`] : []),
        ...(r.plan?.length ? [`plan ${r.plan.filter((t) => t.status === 'completed').length} of ${r.plan.length} done · active: ${r.plan.find((t) => t.status === 'in_progress')?.title ?? 'none'}`] : []),
        ...(r.item ? [`work item ${r.item}`] : []),
        `tests ${r.tests.map((t) => `${t.ok ? 'pass' : 'FAIL'} ${t.command}`).join('; ') || 'none'}`,
        verificationLine(r),
        ...(r.approvals.length ? [`approvals ${r.approvals.map((a) => `${a.tool} ${a.decision}`).join(', ')}`] : []),
        ...(r.errors.length ? [`errors: ${r.errors.slice(-3).join(' | ')}`] : []),
        ...(r.report ? ['', r.report] : []),
      ].join('\n'));
      return 0;
    }
    let seen = after;
    for (;;) {
      for (const e of io.store.events(r.id, seen)) {
        seen = e.seq;
        io.out(json ? JSON.stringify(e) : `${String(e.seq).padStart(4)} ${new Date(e.at).toISOString().slice(11, 19)} ${e.type.padEnd(9)} ${Object.entries(e.data).map(([k, v]) => `${k}=${String(v)}`).join(' ')}`);
      }
      if (!follow || isFinal(io.store.get(r.id)?.state ?? 'FAILED')) return 0;
      await new Promise((ok) => setTimeout(ok, 500));
    }
  }
  io.out('usage: onecrew runs [list|team|platform|share|show|plan|link|timeline|tool|export|observe|audit|events|pause|resume|interfere|redirect|modify|stop|cancel] <run|last> [text] [--json]');
  return 2;
}
