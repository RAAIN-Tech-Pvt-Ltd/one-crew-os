/** A run nobody has to wait for (issues 402 and 403). */
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { onecrewEntry } from '../entry.ts';
import { qaDir } from './plan.ts';
import { pullRecords } from './pull.ts';
import { QaRuns } from './runs.ts';

/** Starts a `qa run` in a process of its own, which goes on when this one ends, and waits until its run is on record. */
export async function startRun(root: string, args: string[], io: { home?: string; env?: NodeJS.ProcessEnv }): Promise<string> {
  const id = await detach(root, args, io, (pid) => new QaRuns(root, io.home).list().find((r) => r.pid === pid)?.id);
  return id;
}

/** Starts the test of a pull request the same way. It is on record before its code is fetched. */
export const startPull = (root: string, n: number, args: string[], io: { home?: string; env?: NodeJS.ProcessEnv }): Promise<string> =>
  detach(root, ['pr', String(n), ...args], io, (pid) => { const r = pullRecords(root, io.home).find((x) => x.number === n); return r && (r.pid === pid || r.outcome !== 'running') && Date.now() - r.at < 60_000 ? `#${n}` : undefined; }, `pull-${n}.log`);

/** Lets an agent rework a pull request in a process of its own. It says how it went in the Inbox and on the pull request. */
export async function startRework(root: string, n: number, io: { home?: string; env?: NodeJS.ProcessEnv }): Promise<string> {
  if (!Number.isInteger(n) || n < 1) throw new Error('it names no pull request');
  const was = pullRecords(root, io.home).find((x) => x.number === n)?.rounds ?? 0;
  await detach(root, ['rework', String(n), '--post'], io, () => ((pullRecords(root, io.home).find((x) => x.number === n)?.rounds ?? 0) > was ? `#${n}` : undefined), `rework-${n}.log`);
  return `an agent works on pull request #${n}`;
}

async function detach(root: string, args: string[], io: { home?: string; env?: NodeJS.ProcessEnv }, begun: (pid: number | undefined) => string | undefined, name = 'background.log'): Promise<string> {
  const dir = qaDir(root, io.home), file = join(dir, name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const log = openSync(file, 'w'), child = spawn(process.execPath, [onecrewEntry(), 'qa', ...args], { cwd: root, detached: true, windowsHide: true, stdio: ['ignore', log, log], env: { ...(io.env ?? process.env), ONECREW_QA_BACKGROUND: '1' } });
  closeSync(log);
  let over = false;
  child.on('exit', () => { over = true; });
  child.on('error', () => { over = true; });
  for (const end = Date.now() + 30_000; Date.now() < end; await new Promise((r) => setTimeout(r, 150))) {
    const mine = begun(child.pid);
    if (mine) { child.unref(); return mine; }
    if (over) break;
  }
  throw new Error(`it did not start: ${readFileSync(file, 'utf8').trim().split('\n').at(-1) || 'it said nothing'}`);
}
