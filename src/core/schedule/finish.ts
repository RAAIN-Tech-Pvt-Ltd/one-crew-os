/**
 * Run some jobs to the end, then optionally power the computer down. `finish` runs the named jobs (or every job),
 * keeps going while any of them is waiting for an account's limit to reset, and stops when every one is done, parked
 * or the deadline passes. Only then, and only when asked with `--then`, does it count down and shut down, sleep or
 * hibernate. A job still waiting at the deadline keeps the computer on: a power-off would stop it from continuing.
 * The countdown can be cancelled from another terminal with `schedule cancel-power`, and every step is logged.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readWaiting } from './agent-job.ts';
import { stateDir, tick, type RunDeps, type RunRecord } from './run.ts';

export const POWER = ['shutdown', 'sleep', 'hibernate'] as const;
export type Power = (typeof POWER)[number];
export const DEFAULT_COUNTDOWN_S = 60;
export const DEFAULT_DEADLINE_HOURS = 24;

const cancelFile = (d: RunDeps): string => join(stateDir(d.root, d.home), 'cancel-power');
export function requestCancel(d: RunDeps): void { mkdirSync(stateDir(d.root, d.home), { recursive: true }); writeFileSync(cancelFile(d), String(Date.now())); }

/** The command that powers this computer down, for each operating system. */
export function powerCommand(action: Power, platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'win32') return action === 'shutdown' ? ['shutdown', '/s', '/t', '0'] : action === 'hibernate' ? ['shutdown', '/h'] : ['rundll32.exe', 'powrprof.dll,SetSuspendState', '0,1,0'];
  if (platform === 'darwin') return action === 'shutdown' ? ['osascript', '-e', 'tell application "System Events" to shut down'] : ['pmset', 'sleepnow'];
  return ['systemctl', action === 'shutdown' ? 'poweroff' : action === 'sleep' ? 'suspend' : 'hibernate'];
}

export interface FinishSeams {
  sleep: (ms: number) => Promise<void>;
  power: (cmd: string[]) => { ok: boolean; message?: string };
}

export const realFinishSeams: FinishSeams = {
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  power: (cmd) => { const r = spawnSync(cmd[0]!, cmd.slice(1), { encoding: 'utf8', windowsHide: true }); return { ok: r.status === 0, message: `${r.stderr ?? ''}`.trim() }; },
};

export interface FinishOptions { ids: string[]; then?: Power; countdownS?: number; deadlineHours?: number; pollS?: number; platform?: NodeJS.Platform }
export interface FinishResult { ran: RunRecord[]; waiting: string[]; powered?: Power; cancelled: boolean; reason: string }

export async function finish(d: RunDeps, o: FinishOptions, seams: FinishSeams = realFinishSeams): Promise<FinishResult> {
  const now = (): number => (d.now ?? Date.now)();
  const say = (t: string): void => d.out?.(t);
  const deadline = now() + (o.deadlineHours ?? DEFAULT_DEADLINE_HOURS) * 3_600_000;
  const ran: RunRecord[] = [];
  rmSync(cancelFile(d), { force: true });
  let first = true;
  for (;;) {
    // The first round starts the jobs; later rounds only continue the runs whose reset has come, so nothing starts twice.
    // A run already waiting for its reset is not started again before it.
    const asleep = new Set(Object.entries(readWaiting(d)).filter(([, w]) => w.until > now()).map(([id]) => id));
    const ready = first ? o.ids.filter((id) => !asleep.has(id)) : Object.entries(readWaiting(d)).filter(([id, w]) => w.until <= now() && (!o.ids.length || o.ids.includes(id))).map(([id]) => id);
    if ((first && !o.ids.length) || ready.length) {
      const round = await tick(d, first && !o.ids.length ? undefined : ready);
      if (round.skipped === 'locked') say('another run is in progress on this machine; waiting'); else ran.push(...round.ran);
    }
    first = false;
    const waits = Object.entries(readWaiting(d)).filter(([id]) => !o.ids.length || o.ids.includes(id));
    if (!waits.length) break;
    if (now() >= deadline) break;
    const until = Math.min(...waits.map(([, w]) => w.until));
    const wait = Math.min(Math.max(until - now(), (o.pollS ?? 30) * 1000), deadline - now());
    say(`waiting for ${waits.map(([id]) => id).join(', ')}; the first limit resets ${new Date(until).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
    await seams.sleep(wait);
  }
  const waiting = Object.keys(readWaiting(d)).filter((id) => !o.ids.length || o.ids.includes(id));
  if (waiting.length) {
    say(`the deadline passed with ${waiting.join(', ')} still waiting; the computer stays on so they can continue`);
    return { ran, waiting, cancelled: false, reason: 'jobs still waiting at the deadline' };
  }
  say(`done: ${ran.length} run(s), ${ran.filter((r) => r.outcome === 'failed' || r.outcome === 'timeout').length} failed`);
  if (!o.then) return { ran, waiting: [], cancelled: false, reason: 'done' };

  const seconds = o.countdownS ?? DEFAULT_COUNTDOWN_S;
  say(`this computer will ${o.then} in ${seconds} seconds. Cancel from another terminal: onecrew schedule cancel-power`);
  for (let left = seconds; left > 0; left -= 1) {
    if (existsSync(cancelFile(d))) { rmSync(cancelFile(d), { force: true }); say(`cancelled: the computer stays on`); return { ran, waiting: [], cancelled: true, reason: 'cancelled by a person' }; }
    await seams.sleep(1000);
  }
  if (existsSync(cancelFile(d))) { rmSync(cancelFile(d), { force: true }); say('cancelled: the computer stays on'); return { ran, waiting: [], cancelled: true, reason: 'cancelled by a person' }; }
  const cmd = powerCommand(o.then, o.platform);
  say(`${o.then}: ${cmd.join(' ')}`);
  const out = seams.power(cmd);
  if (!out.ok) { say(`could not ${o.then}: ${out.message || 'the command failed'}`); return { ran, waiting: [], cancelled: false, reason: `the ${o.then} command failed` }; }
  return { ran, waiting: [], powered: o.then, cancelled: false, reason: o.then };
}
