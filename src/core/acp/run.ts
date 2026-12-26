/**
 * One task for one agent over ACP: open it, send the prompt, show what it does, ask the person when it asks for
 * permission, and say honestly how it ended. A stopped or crashed agent is never reported as done.
 */
import type { Readable } from 'node:stream';
import { findSecrets } from '../standards/checks.ts';
import { RunRecorder, type RunLimits } from '../runs/record.ts';
import type { RunStore } from '../runs/store.ts';
import { AcpClient, AcpError } from './client.ts';
import type { AcpLimits, PermissionRequest } from './client.ts';

export interface TaskOptions {
  file: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  prompt: string;
  out: (line: string) => void;
  /** Where answers to permission questions come from: a terminal, or the daemon's `send`. Null: nobody, refuse. */
  input: Readable | null;
  /** A permission question nobody answers in this time is refused [10 minutes]. */
  askMs?: number;
  /** The whole task [60 minutes]; then the agent is cancelled. */
  timeoutMs?: number;
  limits?: AcpLimits;
  /** Records the task as a run, so the run list and the controls (pause, resume, interrupt, stop) reach it like any agent session. */
  record?: { store: RunStore; session: string; provider: string; account: string; limits?: RunLimits };
}

export interface TaskResult {
  /** done: the turn ended normally. stopped: cancelled, refused or out of room. failed: it could not run or died. */
  outcome: 'done' | 'stopped' | 'failed';
  stopReason: string;
  toolCalls: number;
}

/** Streamed text is printed line by line; a line holding a secret is left out, as everywhere onecrew keeps logs. */
function lineWriter(out: (l: string) => void): { push: (s: string) => void; flush: () => void } {
  let buffer = '';
  const emit = (l: string) => out(findSecrets(l).length ? '(a line was left out: it looked like a secret)' : l);
  return {
    push(s) {
      buffer += s;
      for (;;) {
        const nl = buffer.indexOf('\n');
        if (nl < 0 && buffer.length < 2000) break;
        const cut = nl < 0 ? 2000 : nl;
        emit(buffer.slice(0, cut));
        buffer = buffer.slice(cut + (nl < 0 ? 0 : 1));
      }
    },
    flush() { if (buffer) emit(buffer); buffer = ''; },
  };
}

export async function runTask(o: TaskOptions): Promise<TaskResult> {
  const text = lineWriter(o.out);
  const titles = new Map<string, string>();
  let asked = 0;
  const waiting: ((answer: string) => void)[] = [];
  let ended = false;
  let typed = '';
  const answer = (line: string) => waiting.shift()?.(line.trim());
  const onData = (d: Buffer | string) => {
    const chunk = String(d);
    // `onecrew send <job> 1` writes a single character with no Enter; a terminal writes whole lines.
    if (chunk.length === 1 && chunk !== '\n' && chunk !== '\r' && !typed) { answer(chunk); return; }
    typed += chunk;
    for (let nl = typed.indexOf('\n'); nl >= 0; nl = typed.indexOf('\n')) {
      const line = typed.slice(0, nl);
      typed = typed.slice(nl + 1);
      answer(line);
    }
  };
  const onEnd = () => { ended = true; for (const w of waiting.splice(0)) w(''); };
  o.input?.on('data', onData);
  o.input?.on('end', onEnd);

  const permission = async (r: PermissionRequest): Promise<string | null> => {
    asked += 1;
    text.flush();
    o.out(`permission #${asked}: ${r.title}`);
    r.options.forEach((opt, i) => o.out(`  ${i + 1}) ${opt.name} (${opt.kind.replace('_', ' ')})`));
    if (!o.input || ended) { o.out('refused: nobody can answer here'); rec?.on({ kind: 'denied', tool: r.title }); return null; }
    o.out(`answer with the number (no answer in ${Math.round((o.askMs ?? 600_000) / 60_000)} minutes refuses)`);
    const answer = await new Promise<string>((resolve) => {
      const done = (a: string) => { clearTimeout(timer); resolve(a); };
      const timer = setTimeout(() => { const i = waiting.indexOf(done); if (i >= 0) waiting.splice(i, 1); resolve(''); }, o.askMs ?? 600_000);
      waiting.push(done);
    });
    const picked = r.options[Number(answer) - 1];
    o.out(picked ? `answered: ${picked.name}` : 'refused: no valid answer');
    if (!picked) rec?.on({ kind: 'denied', tool: r.title });
    return picked?.optionId ?? null;
  };

  const run = o.record ? o.record.store.create({ session: o.record.session, provider: o.record.provider, account: o.record.account, dir: o.cwd, request: o.prompt, pid: process.pid }) : undefined;
  const rec = run && o.record ? new RunRecorder(o.record.store, run.id, (t) => o.out(t), o.record.limits) : undefined;
  rec?.start();
  let toolCalls = 0;
  let logged = 0;
  const client = new AcpClient({
    permission,
    // An agent's own error output can be long; its first lines say what is wrong.
    log: (l) => { logged += 1; if (logged <= 12) o.out(`  [agent] ${l}`); else if (logged === 13) o.out('  [agent] (more output left out)'); },
    update: (u) => {
      const kind = u.sessionUpdate;
      const content = u.content as { type?: string; text?: string } | undefined;
      if (kind === 'agent_message_chunk' && content?.type === 'text') { text.push(content.text ?? ''); rec?.on({ kind: 'text', text: (rec.report + (content.text ?? '')).slice(-2000) }); }
      else if (kind === 'tool_call') {
        toolCalls += 1;
        titles.set(String(u.toolCallId), String(u.title ?? 'tool'));
        rec?.on({ kind: 'tool', name: titles.get(String(u.toolCallId))!, detail: '' });
        // The call past the run's limit cancels the turn at once.
        if (rec?.stopped) void client.cancel();
        text.flush();
        o.out(`> ${titles.get(String(u.toolCallId))}`);
      } else if (kind === 'tool_call_update' && (u.status === 'failed' || u.status === 'completed')) {
        text.flush();
        o.out(`  ${u.status === 'failed' ? 'failed' : 'done'}: ${titles.get(String(u.toolCallId)) ?? String(u.toolCallId)}`);
      }
    },
  }, o.limits);

  const stop = () => { void client.cancel(); };
  // A stop or redirect from outside ends the run record; the agent is then asked to cancel its turn.
  const watch = rec ? setInterval(() => { if (rec.cancelled()) stop(); }, 1000) : undefined;
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const { agent } = await client.open(o.file, o.args, o.cwd, o.env);
    rec?.attach(client.pid);
    o.out(`${agent} connected`);
    await client.newSession(o.cwd);
    const stopReason = await client.prompt(o.prompt, o.timeoutMs ?? 3_600_000);
    text.flush();
    const outcome = stopReason === 'end_turn' ? 'done' : 'stopped';
    o.out(`${outcome === 'done' ? 'finished' : `stopped (${stopReason})`}; ${toolCalls} tool call(s)`);
    rec?.end(outcome === 'done');
    return { outcome, stopReason, toolCalls };
  } catch (e) {
    text.flush();
    const code = e instanceof AcpError ? e.code : 'crash';
    o.out(`interrupted: ${(e as Error).message}`);
    rec?.end(false);
    return { outcome: 'failed', stopReason: code, toolCalls };
  } finally {
    if (watch) clearInterval(watch);
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    if (client.droppedLines) o.out(`(${client.droppedLines} line(s) from the agent were not protocol messages and were dropped)`);
    o.input?.off('data', onData);
    o.input?.off('end', onEnd);
    o.input?.pause();
    await client.close();
  }
}
