/**
 * Control of a running agent: observe, audit, interfere, redirect, modify, pause, resume and stop. Every request is
 * written to the run's audit log with who asked and what came of it; what a provider cannot do is answered `unsupported`.
 */
import { userInfo } from 'node:os';
import { isFinal, type RunRecord, type RunStore } from './store.ts';
import { interrupt, isAlive, killTree, suspend } from './tree.ts';

export type Action = 'interfere' | 'redirect' | 'modify' | 'pause' | 'resume' | 'stop';
export const ACTIONS: readonly Action[] = ['interfere', 'redirect', 'modify', 'pause', 'resume', 'stop'];
export type Outcome = { result: 'done' | 'unsupported' | 'refused'; message: string };

export interface LifecycleDeps {
  store: RunStore;
  who?: string;
  /** Starts the next request of a session; absent where nothing can start one. */
  start?: (session: string, request: string) => Promise<void>;
}

const who = (): string => { try { return userInfo().username; } catch { return 'unknown'; } };

export async function control(d: LifecycleDeps, action: Action, run: RunRecord, text = ''): Promise<Outcome> {
  const out = await decide(d, action, run, text);
  d.store.audit(run.id, { who: d.who ?? who(), action, result: out.result, ...(text ? { detail: text } : {}) });
  return out;
}

async function decide(d: LifecycleDeps, action: Action, run: RunRecord, text: string): Promise<Outcome> {
  const now = d.store.get(run.id)!;
  if (isFinal(now.state)) return { result: 'refused', message: `${now.id} is already ${now.state}` };
  // The scheduler runs an automation's agent, so marking the record stopped here would leave the agent working.
  if (now.job) return { result: 'unsupported', message: `${now.id} belongs to the automation ${now.job}; stop it with: jobs stop schedule:${now.job}` };
  const pid = now.childPid;
  const running = !!pid && isAlive(pid);
  if (action === 'stop') {
    if (pid && running) killTree(pid);
    d.store.cancel(now.id);
    return { result: 'done', message: `${now.id} stopped${pid && running ? ' with everything it started' : ''}` };
  }
  if (action === 'redirect' || action === 'modify') {
    // An ACP task is a one-shot job, not a session that can take a next request; it is stopped, not redirected.
    if (now.session.startsWith('acp:')) return { result: 'unsupported', message: `${now.id} is an ACP task: it has no session to carry a new instruction; use stop, then start a new task` };
    if (!text) return { result: 'refused', message: `${action} needs the new instruction` };
    if (!d.start) return { result: 'unsupported', message: 'nothing here can start the next request' };
    if (pid && running) killTree(pid);
    d.store.cancel(now.id);
    await d.start(now.session, action === 'modify' ? `Change to the request you were working on: ${text}` : text);
    return { result: 'done', message: `${now.id} ended; ${action === 'modify' ? 'the change' : 'the new instruction'} was sent to session ${now.session}` };
  }
  if (!pid || !running) return { result: 'refused', message: `${now.id} has no running program to ${action}` };
  if (action === 'interfere') {
    // The provider reads its whole request at the start and has no channel for more input; only an interrupt is supported.
    if (text) return { result: 'unsupported', message: 'the provider takes no input while it runs; use redirect to send a new instruction, or interfere without text to interrupt' };
    return interrupt(pid) ? { result: 'done', message: `${now.id} interrupted` } : { result: 'unsupported', message: 'this system has no supported way to interrupt it; use stop' };
  }
  if (action === 'pause' || action === 'resume') {
    if (action === 'pause' && now.paused) return { result: 'refused', message: `${now.id} is already paused` };
    if (action === 'resume' && !now.paused) return { result: 'refused', message: `${now.id} is not paused` };
    if (!suspend(pid, action === 'pause')) return { result: 'unsupported', message: `this system cannot ${action} a program; it keeps running. Use stop to end it` };
    d.store.patch(now.id, { paused: action === 'pause' });
    d.store.activity(now.id, action === 'pause' ? 'paused' : 'resumed');
    d.store.event(now.id, 'control', { action });
    return { result: 'done', message: `${now.id} ${action === 'pause' ? 'paused' : 'resumed'}` };
  }
  return { result: 'refused', message: `unknown action ${action}` };
}
