/** A run nobody has to wait for (issues 402 and 403). */
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { onecrewEntry } from '../entry.ts';
import { qaDir } from './plan.ts';
import { QaRuns } from './runs.ts';

/** Starts a `qa run` in a process of its own, which goes on when this one ends, and waits until its run is on record. */
export async function startRun(root: string, args: string[], io: { home?: string; env?: NodeJS.ProcessEnv }): Promise<string> {
  const dir = qaDir(root, io.home), file = join(dir, 'background.log');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const log = openSync(file, 'w'), child = spawn(process.execPath, [onecrewEntry(), 'qa', ...args], { cwd: root, detached: true, windowsHide: true, stdio: ['ignore', log, log], env: { ...(io.env ?? process.env), ONECREW_QA_BACKGROUND: '1' } });
  closeSync(log);
  let over = false;
  child.on('exit', () => { over = true; });
  child.on('error', () => { over = true; });
  for (const end = Date.now() + 30_000; Date.now() < end; await new Promise((r) => setTimeout(r, 150))) {
    const mine = new QaRuns(root, io.home).list().find((r) => r.pid === child.pid);
    if (mine) { child.unref(); return mine.id; }
    if (over) break;
  }
  throw new Error(`it did not start: ${readFileSync(file, 'utf8').trim().split('\n').at(-1) || 'it said nothing'}`);
}
