/**
 * Says what a failed run was, in one shape, and decides whether another attempt is allowed. The provider-limit wording
 * lives in `capacity/failure.ts`; this adds the rest of the taxonomy on top of it and never retries without a bound.
 */
import { classifyFailure } from '../capacity/failure.ts';
import { SECRET_PATTERNS } from '../secret-patterns.ts';

export type Category = 'model' | 'tool' | 'shell' | 'environment' | 'network' | 'permission' | 'test-failure' | 'validation' | 'timeout' | 'resource';

export interface FailureInput {
  /** Combined output of the failed step. */
  text: string;
  exitCode?: number | null;
  /** The tool or command that failed, as run. */
  command?: string;
  /** Where in the run it happened: a phase, a step or a file. */
  where?: string;
  timedOut?: boolean;
  /** The step is a quality check the agent can act on: output with no known cause is a failed check, not an unknown error. */
  check?: boolean;
  /** What was tried (model and account). The same error after a different approach is not a repeat. */
  attempt?: string;
  /** The step changes or removes something that cannot be put back by running it again. */
  destructive?: boolean;
  now?: number;
}

export interface FailureReport {
  category: Category;
  what: string;
  where: string;
  /** Present only when the output says why; never guessed. */
  why?: string;
  command?: string;
  /** The end of the output with credentials removed. */
  output: string;
  retrySafe: boolean;
  recovery: string;
  needsPerson: boolean;
  destructive: boolean;
  /** Two failures with the same fingerprint are the same error. */
  fingerprint: string;
}

const OUTPUT_LIMIT = 2000;

/** Replaces every credential-shaped string; the output is shown to people and written to the history. */
export function redact(text: string): string {
  return SECRET_PATTERNS.reduce((t, [re]) => t.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`), '[redacted]'), text);
}

const lastLine = (t: string): string => t.split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? '';
const tailLines = (t: string, n: number): string => t.split('\n').map((l) => l.trim()).filter(Boolean).slice(-n).join(' | ');
/** Drops what changes between identical errors (addresses, times, durations) and keeps what tells errors apart. */
const normalise = (l: string): string => l.replace(/0x[0-9a-f]+/gi, '#').replace(/\d{4}-\d{2}-\d{2}[T ][\d:.]+Z?/g, '#').replace(/\b\d+(?:\.\d+)? ?m?s\b/g, '#').replace(/\s+/g, ' ').slice(0, 240);

interface Rule { category: Category; re: RegExp; what: string; retrySafe: boolean; recovery: string; needsPerson: boolean }

// Specific wording first; the first match wins.
const RULES: Rule[] = [
  { category: 'resource', re: /ENOMEM|out of memory|heap out of memory|ENOSPC|no space left|too many open files|EMFILE/i, what: 'The machine ran out of memory, disk or file handles', retrySafe: false, recovery: 'Free the resource (close processes, clear disk space), then run it again.', needsPerson: true },
  { category: 'permission', re: /EACCES|EPERM|permission denied|operation not permitted|not allowed to/i, what: 'The operation was not permitted', retrySafe: false, recovery: 'Check who owns the file or folder, or whether the agent was allowed the tool. Do not widen access to get past it without reading what it opens.', needsPerson: true },
  { category: 'environment', re: /ENOENT|command not found|not recognized as an internal or external command|cannot find module|No such file or directory|executable file not found/i, what: 'A program or file the step needs is missing', retrySafe: false, recovery: 'Install or restore what is missing (the message names it), then run it again.', needsPerson: true },
  { category: 'test-failure', re: /\b\d+ (?:tests? )?failed\b|failing tests|^\s*(?:FAIL|✖)\b|AssertionError|^ℹ fail [1-9]/im, what: 'A test failed', retrySafe: true, recovery: 'Read the failing test output, fix the cause in the code, and run the tests again. Do not edit the test to pass.', needsPerson: false },
  { category: 'validation', re: /validation (?:failed|error)|schema|invalid (?:argument|input|option|value|json)|unexpected token|unknown (?:option|flag|argument)/i, what: 'The input was rejected as invalid', retrySafe: false, recovery: 'Correct the input the message points at; running the same input again fails the same way.', needsPerson: true },
];

const MODEL_RECOVERY: Record<string, { what: string; retrySafe: boolean; recovery: string; needsPerson: boolean }> = {
  'session-limit': { what: 'The model account hit its session limit', retrySafe: false, recovery: 'Wait for the window to reset or continue on another account.', needsPerson: false },
  'weekly-limit': { what: 'The model account hit its weekly limit', retrySafe: false, recovery: 'Continue on another account, or wait for the weekly reset.', needsPerson: false },
  'rate-limit': { what: 'The model provider is rate limiting requests', retrySafe: true, recovery: 'Wait a short time and retry; the retries are bounded.', needsPerson: false },
  overloaded: { what: 'The model provider is overloaded', retrySafe: true, recovery: 'Wait a short time and retry; the retries are bounded.', needsPerson: false },
  auth: { what: 'The model account is not signed in or the key was refused', retrySafe: false, recovery: 'Sign in again or fix the key (onecrew agents), then run it again.', needsPerson: true },
};

export function describeFailure(input: FailureInput): FailureReport {
  const text = input.text ?? '';
  const destructive = input.destructive === true;
  const output = redact(text).slice(-OUTPUT_LIMIT);
  const base = { where: input.where ?? 'unknown step', ...(input.command ? { command: input.command } : {}), output, destructive };
  const why = (): string | undefined => { const l = redact(lastLine(text)); return l ? l.slice(0, 200) : undefined; };
  const done = (category: Category, r: { what: string; retrySafe: boolean; recovery: string; needsPerson: boolean }, withWhy = true): FailureReport => {
    const w = withWhy ? why() : undefined;
    const retrySafe = r.retrySafe && !destructive;
    return {
      category, what: r.what, ...base, ...(w ? { why: w } : {}), retrySafe,
      recovery: destructive && r.retrySafe ? `${r.recovery} This step is destructive, so it is not retried until its safety has been assessed.` : r.recovery,
      needsPerson: r.needsPerson || (destructive && r.retrySafe), fingerprint: `${input.attempt ?? ''}|${category}:${normalise(tailLines(output, 3))}`,
    };
  };

  if (input.timedOut) return done('timeout', { what: 'The step did not finish in time', retrySafe: true, recovery: 'Check whether it is stuck; raise the time limit only if it was making progress.', needsPerson: false });
  const cap = classifyFailure(text, input.now ?? Date.now());
  if (cap.kind === 'network') return done('network', { what: 'The network connection failed', retrySafe: true, recovery: 'Check the connection and retry; the retries are bounded.', needsPerson: false });
  const model = MODEL_RECOVERY[cap.kind];
  if (model) return done('model', model);
  for (const r of RULES) if (r.re.test(text)) return done(r.category, r);
  if (input.check) return done('test-failure', { what: `The check exited with code ${input.exitCode ?? 'unknown'}`, retrySafe: true, recovery: 'Read the check output, fix the cause in the code, and run the check again. Do not weaken the check.', needsPerson: false });
  const failed = input.exitCode !== undefined && input.exitCode !== null && input.exitCode !== 0;
  return done(input.command ? 'shell' : 'tool', { what: failed ? `${input.command ? 'The command' : 'The tool'} exited with code ${input.exitCode}` : `${input.command ? 'The command' : 'The tool'} failed`, retrySafe: false, recovery: 'The cause is not known from the output. Read it, and run the step by hand before trying again.', needsPerson: true });
}

export interface RetryLimits {
  /** Attempts allowed after the first; default 3. */
  maxRetries?: number;
  /** A person or a check has judged a destructive step safe to run again. */
  safetyAssessed?: boolean;
}
export interface RetryDecision { retry: boolean; reason: string }

/** Whether the run may try again, given every failure so far (oldest first). The answer is a stop unless all rules allow it. */
export function decideRetry(history: FailureReport[], limits: RetryLimits = {}): RetryDecision {
  const max = limits.maxRetries ?? 3;
  const last = history.at(-1);
  if (!last) return { retry: false, reason: 'nothing has failed' };
  const stop = (reason: string): RetryDecision => ({ retry: false, reason: `${reason}. ${last.recovery}` });
  if (last.destructive && !limits.safetyAssessed) return stop('stopped: the failed step is destructive and has not been assessed as safe to repeat');
  if (last.needsPerson) return stop(`stopped: a person is needed (${last.category}: ${last.what})`);
  if (!last.retrySafe) return stop(`stopped: retrying a ${last.category} failure is not safe`);
  if (history.length > max) return stop(`stopped: it failed ${history.length} times and the limit is ${max} retries`);
  if (history.length >= 2 && history.at(-2)!.fingerprint === last.fingerprint) return stop('stopped: the same error happened twice in a row, so another attempt will not differ');
  return { retry: true, reason: `retry ${history.length} of ${max}: ${last.what}` };
}

/** One readable block for a terminal or a log. */
export function renderFailure(r: FailureReport): string[] {
  return [
    `${r.category}: ${r.what}`,
    `  where:    ${r.where}${r.command ? ` (${r.command})` : ''}`,
    ...(r.why ? [`  why:      ${r.why}`] : ['  why:      not stated in the output']),
    `  retry:    ${r.retrySafe ? 'safe' : 'not safe'}${r.needsPerson ? '; a person is needed' : ''}`,
    `  recovery: ${r.recovery}`,
  ];
}
