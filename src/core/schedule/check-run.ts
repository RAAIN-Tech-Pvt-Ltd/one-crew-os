/**
 * Running one check job, and where a workspace's schedule keeps its state. Kept apart from run.ts so the agent job can
 * run a check for its finding without importing the scheduler that dispatches it.
 */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { dataHome, workspaceId } from '../paths.ts';
import type { WorkStore } from '../work/store.ts';
import { commandFor } from './schedule.ts';
import type { Job } from './schedule.ts';

export interface RunRecord {
  job: string;
  startedAt: number;
  ms: number;
  /** passed: nothing found · found: the check reported problems · failed: it could not run · timeout */
  outcome: 'passed' | 'found' | 'failed' | 'timeout' | 'waiting';
  exitCode: number | null;
  /** The last lines of its output. */
  tail: string[];
  item?: string;
  /** The runner that ran it, so a history shared across machines says where each job ran. */
  runner?: string;
  /** What a person reads later: what started the run, what it did, what it cost, what is left for them. */
  summary?: string[];
}

/** Per machine: when each job last ran, its history, and the lock that keeps two ticks apart. */
export function stateDir(root: string, home: string = dataHome()): string {
  return join(home, 'schedules', workspaceId(root));
}

export interface RunDeps {
  root: string;
  /** The onecrew command line, e.g. [node, bin/onecrew.js]. */
  onecrew: string[];
  /** The work map, or null where findings are not filed (CI). */
  store: WorkStore | null;
  now?: () => number;
  home?: string;
  out?: (text: string) => void;
  /** The name of the runner this machine is: a job assigned to another runner is left alone. */
  runner?: string;
  /** This machine is a shared server: a job runs only where it names this runner, never for everyone. */
  shared?: boolean;
}

const MAX_TAIL = 30;
/** A report is its text, so all of it is kept. */
const REPORT_LINES = 400;

/** Runs a job's check command to its end, or to its time limit, and says how it went. Never throws for the check's own
 * failure. Agent jobs go through runJob in run.ts. */
export function runCheck(job: Job, d: RunDeps): Promise<RunRecord> {
  const startedAt = (d.now ?? Date.now)();
  const cmd = commandFor(job);
  const limitMs = (job.timeoutMinutes ?? (job.check === 'qa' ? 120 : 30)) * 60_000;
  return new Promise((resolve) => {
    const [bin, ...args] = 'onecrew' in cmd ? [...d.onecrew, ...cmd.onecrew] : [cmd.shell];
    const child = spawn(bin as string, args, {
      cwd: d.root,
      shell: !('onecrew' in cmd),
      // No terminal: a check that wants to ask a question gets no answer and must not wait for one.
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NO_COLOR: '1', ONECREW_SCHEDULED: job.id },
      windowsHide: true,
    });
    let text = '';
    const keep = (b: Buffer) => { text = (text + b.toString('utf8')).slice(-20_000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, limitMs);
    const done = (code: number | null, error?: Error) => {
      clearTimeout(timer);
      const tail = (error ? `${text}\n${error.message}` : text).trimEnd().split(/\r?\n/).slice(-(job.check === 'briefing' ? REPORT_LINES : MAX_TAIL));
      // onecrew's commands exit 1 for a finding and 2 when they could not run; for your own command any failure is a finding.
      const found = 'onecrew' in cmd ? code === 1 : code !== 0;
      const outcome: RunRecord['outcome'] = timedOut ? 'timeout' : error ? 'failed' : code === 0 ? 'passed' : found ? 'found' : 'failed';
      resolve({ job: job.id, startedAt, ms: (d.now ?? Date.now)() - startedAt, outcome, exitCode: code, tail });
    };
    child.on('error', (e) => done(null, e));
    child.on('close', (code) => done(code));
  });
}
