/**
 * How reliable agent runs are, measured from counts and never from content. A signal says what happened in a run (it
 * finished, its checks passed, how many tool calls failed, how many retries, how often a person stepped in) and names a
 * failure only by category and fingerprint. Raw output, prompts and file contents are not accepted, so the file is safe
 * to keep and to aggregate. Nothing here is sent anywhere or used for training.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { redact } from './agentops/failures.ts';

export interface RunSignal {
  at: string;
  /** Run or task id; an opaque label, not a description. */
  run: string;
  success: boolean;
  /** Did the run's own checks pass? Undefined when none ran: that is not a pass. */
  verified?: boolean;
  toolCalls: number;
  toolFailures: number;
  retries: number;
  /** Retries that hit the same fingerprint as the attempt before: they changed nothing. */
  repeatedFailures: number;
  /** A person corrected the run, rejected its plan, or found a wrong assumption. */
  corrections: number;
  rejectedPlans: number;
  wrongAssumptions: number;
  incomplete: boolean;
  /** The checks passed before and failed after this run. */
  regression: boolean;
  costUsd?: number;
  feedback?: 'good' | 'bad';
  /** Failure fingerprints seen, with category. No output text. */
  failures: { category: string; fingerprint: string }[];
}

const COUNTS = ['toolCalls', 'toolFailures', 'retries', 'repeatedFailures', 'corrections', 'rejectedPlans', 'wrongAssumptions'] as const;

/** Builds a valid signal. Unknown or negative counts are refused rather than clamped: a wrong number is not data. */
export function signal(input: Partial<Omit<RunSignal, 'at'>> & { run: string; success: boolean }, now = Date.now()): RunSignal {
  if (!input.run.trim() || /\s/.test(input.run.trim())) throw new Error('run is an id without spaces, not a description');
  const s: RunSignal = {
    at: new Date(now).toISOString(), run: input.run.trim(), success: input.success,
    ...(input.verified === undefined ? {} : { verified: input.verified }),
    toolCalls: 0, toolFailures: 0, retries: 0, repeatedFailures: 0, corrections: 0, rejectedPlans: 0, wrongAssumptions: 0,
    incomplete: input.incomplete ?? !input.success, regression: input.regression ?? false,
    ...(input.costUsd === undefined ? {} : { costUsd: input.costUsd }),
    ...(input.feedback ? { feedback: input.feedback } : {}),
    failures: (input.failures ?? []).map((f) => ({ category: String(f.category).slice(0, 40), fingerprint: redact(String(f.fingerprint)).slice(0, 300) })),
  };
  for (const k of COUNTS) {
    const v = input[k] ?? 0;
    if (!Number.isInteger(v) || v < 0) throw new Error(`${k} must be a whole number, 0 or more`);
    s[k] = v;
  }
  if (s.toolFailures > s.toolCalls) throw new Error('toolFailures cannot be more than toolCalls');
  if (s.repeatedFailures > s.retries) throw new Error('repeatedFailures cannot be more than retries');
  if (input.costUsd !== undefined && !(Number.isFinite(input.costUsd) && input.costUsd >= 0)) throw new Error('costUsd must be 0 or more');
  if (s.success && s.incomplete) throw new Error('a run cannot be both successful and incomplete');
  return s;
}

export function record(file: string, s: RunSignal): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(s)}\n`);
}

export function readSignals(file: string): RunSignal[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as RunSignal]; } catch { return []; } });
}

export interface Metrics {
  runs: number;
  /** Fractions are null when there is nothing to divide by: no data is not 0% and not 100%. */
  completionRate: number | null;
  /** Of runs that ran checks, how many passed them. */
  testPassRate: number | null;
  regressionRate: number | null;
  toolReliability: number | null;
  retriesPerRun: number | null;
  repeatedFailureRate: number | null;
  interventionsPerRun: number | null;
  /** Spend divided by successful runs; null when none succeeded or no cost is known. */
  costPerSuccess: number | null;
}

const ratio = (a: number, b: number): number | null => (b > 0 ? a / b : null);
const sum = (xs: RunSignal[], f: (s: RunSignal) => number): number => xs.reduce((n, s) => n + f(s), 0);

export function metrics(signals: RunSignal[]): Metrics {
  const checked = signals.filter((s) => s.verified !== undefined);
  const successes = signals.filter((s) => s.success);
  const priced = signals.filter((s) => s.costUsd !== undefined);
  const retries = sum(signals, (s) => s.retries);
  return {
    runs: signals.length,
    completionRate: ratio(successes.length, signals.length),
    testPassRate: ratio(checked.filter((s) => s.verified).length, checked.length),
    regressionRate: ratio(signals.filter((s) => s.regression).length, signals.length),
    toolReliability: ratio(sum(signals, (s) => s.toolCalls - s.toolFailures), sum(signals, (s) => s.toolCalls)),
    retriesPerRun: ratio(retries, signals.length),
    repeatedFailureRate: ratio(sum(signals, (s) => s.repeatedFailures), retries),
    interventionsPerRun: ratio(sum(signals, (s) => s.corrections + s.rejectedPlans + s.wrongAssumptions), signals.length),
    costPerSuccess: successes.length && priced.length ? sum(priced, (s) => s.costUsd ?? 0) / successes.length : null,
  };
}

/** Metrics per calendar week (ISO year-week of the signal's date), oldest first, so a trend is visible. */
export function byWeek(signals: RunSignal[]): { week: string; metrics: Metrics }[] {
  const weeks = new Map<string, RunSignal[]>();
  for (const s of signals) {
    const d = new Date(s.at);
    const jan1 = Date.UTC(d.getUTCFullYear(), 0, 1);
    const wk = Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - jan1) / (7 * 86400_000)) + 1;
    const key = `${d.getUTCFullYear()}-W${String(wk).padStart(2, '0')}`;
    weeks.set(key, [...(weeks.get(key) ?? []), s]);
  }
  return [...weeks.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([week, xs]) => ({ week, metrics: metrics(xs) }));
}

export interface EvalCase {
  id: string;
  category: string;
  fingerprint: string;
  /** How many runs hit it, and in how many distinct runs. */
  occurrences: number;
  runs: string[];
  /** What a passing run must show. It is a statement to check, not a script. */
  expect: string;
  /** When the failure was last recorded. */
  lastSeen: string;
  /** Runs recorded after it was last seen, and how many of those succeeded. */
  runsSince: number;
  cleanSince: number;
  /**
   * `open` until QUIET_AFTER runs in a row have succeeded since it was last seen; then `quiet`. Quiet is not fixed: the
   * case stays listed, and one more occurrence makes it open again.
   */
  state: 'open' | 'quiet';
}

/** Successful runs since a case's last occurrence before it counts as quiet. */
export const QUIET_AFTER = 3;

/** A failure seen in `min` or more distinct runs becomes a repeatable case. Single events are noise. */
export function evalCases(signals: RunSignal[], min = 2): EvalCase[] {
  const seen = new Map<string, { category: string; fingerprint: string; runs: Set<string>; n: number; last: number }>();
  // The file is written in the order runs end, so a signal's place in it says what came after.
  signals.forEach((s, at) => {
    for (const f of s.failures) {
      const key = `${f.category}\u0000${f.fingerprint}`;
      const e = seen.get(key) ?? { category: f.category, fingerprint: f.fingerprint, runs: new Set<string>(), n: 0, last: at };
      e.runs.add(s.run);
      e.n++;
      e.last = at;
      seen.set(key, e);
    }
  });
  return [...seen.values()].filter((e) => e.runs.size >= min).sort((a, b) => b.runs.size - a.runs.size || a.fingerprint.localeCompare(b.fingerprint)).map((e, i) => {
    const after = signals.slice(e.last + 1);
    let streak = 0;
    for (const s of after) streak = s.success ? streak + 1 : 0;
    return {
      id: `case-${String(i + 1).padStart(3, '0')}`, category: e.category, fingerprint: e.fingerprint, occurrences: e.n, runs: [...e.runs].sort(),
      expect: `A run that meets the same condition (${e.category}: ${e.fingerprint.slice(0, 120)}) finishes with its checks passing, or stops with a clear reason. It does not repeat the failure.`,
      lastSeen: signals[e.last]!.at, runsSince: after.length, cleanSince: after.filter((s) => s.success).length,
      state: streak >= QUIET_AFTER ? 'quiet' : 'open',
    };
  });
}

const pct = (v: number | null): string => (v === null ? 'no data' : `${(v * 100).toFixed(0)}%`);
const num = (v: number | null, d = 2): string => (v === null ? 'no data' : v.toFixed(d));

export function renderMetrics(m: Metrics): string[] {
  return [
    `${m.runs} run(s)`,
    `  completed:           ${pct(m.completionRate)}`,
    `  checks passed:       ${pct(m.testPassRate)} (of runs that ran checks)`,
    `  regressions:         ${pct(m.regressionRate)}`,
    `  tool calls ok:       ${pct(m.toolReliability)}`,
    `  retries per run:     ${num(m.retriesPerRun)}`,
    `  retries that repeated the same failure: ${pct(m.repeatedFailureRate)}`,
    `  interventions/run:   ${num(m.interventionsPerRun)} (corrections, rejected plans, wrong assumptions)`,
    `  cost per success:    ${m.costPerSuccess === null ? 'no data' : `$${m.costPerSuccess.toFixed(2)}`}`,
    'Counts and categories only. No prompts, output or file contents are stored, and none is used for training.',
  ];
}

export const RELIABILITY_HELP = `onecrew reliability                       measures over all recorded runs
onecrew reliability weekly                the same, per week, to show a trend
onecrew reliability roles                 each role assistant: runs finished, what people approved or sent back, cost
onecrew reliability cases [--min n]       failures seen in n or more runs (default 2), as repeatable evaluation cases,
                                          each open or quiet by the runs recorded since it was last seen
onecrew reliability record <run> --success|--failed [--verified|--unverified] [--tool-calls n] [--tool-failures n]
    [--retries n] [--repeated n] [--corrections n] [--rejected-plans n] [--wrong-assumptions n] [--regression]
    [--cost usd] [--feedback good|bad] [--failure category:fingerprint]
Only counts and failure categories are kept, on this computer.`;

export function reliabilityCommand(args: string[], file: string, out: (t: string) => void, now = Date.now()): number {
  const flag = (n: string): string | undefined => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1]; };
  const all = (n: string): string[] => args.flatMap((a, i) => (a === n && args[i + 1] ? [args[i + 1]!] : []));
  const int = (n: string): number | undefined => { const v = flag(n); return v === undefined ? undefined : Number(v); };
  const counts = (): Partial<Record<(typeof COUNTS)[number], number>> => {
    const flags: Record<(typeof COUNTS)[number], string> = { toolCalls: '--tool-calls', toolFailures: '--tool-failures', retries: '--retries', repeatedFailures: '--repeated', corrections: '--corrections', rejectedPlans: '--rejected-plans', wrongAssumptions: '--wrong-assumptions' };
    return Object.fromEntries(COUNTS.flatMap((k) => { const v = int(flags[k]); return v === undefined ? [] : [[k, v]]; }));
  };
  const [sub = 'show'] = args;
  try {
    if (sub === 'record') {
      const run = args[1];
      if (!run || run.startsWith('--')) { out(RELIABILITY_HELP); return 2; }
      if (args.includes('--success') === args.includes('--failed')) { out('say --success or --failed'); return 2; }
      const fbRaw = flag('--feedback');
      if (fbRaw && fbRaw !== 'good' && fbRaw !== 'bad') { out('--feedback is good or bad'); return 2; }
      const fb: 'good' | 'bad' | undefined = fbRaw === 'good' || fbRaw === 'bad' ? fbRaw : undefined;
      const failures = all('--failure').map((f) => { const [category, ...rest] = f.split(':'); return { category: category ?? '', fingerprint: rest.join(':') }; });
      const cost = flag('--cost');
      const s = signal({
        run, success: args.includes('--success'),
        ...(args.includes('--verified') ? { verified: true } : args.includes('--unverified') ? { verified: false } : {}),
        ...counts(), ...(cost === undefined ? {} : { costUsd: Number(cost) }), ...(fb ? { feedback: fb } : {}), regression: args.includes('--regression'),
        failures,
      }, now);
      record(file, s);
      out(`Recorded ${s.run}: ${s.success ? 'success' : 'not successful'}.`);
      return 0;
    }
    const signals = readSignals(file);
    if (sub === 'weekly') {
      if (!signals.length) out('No runs recorded.');
      for (const w of byWeek(signals)) { out(w.week); for (const l of renderMetrics(w.metrics).slice(0, -1)) out(l); }
      return 0;
    }
    if (sub === 'cases') {
      const min = int('--min') ?? 2;
      const cases = evalCases(signals, min);
      if (args.includes('--json')) { out(JSON.stringify(cases, null, 2)); return 0; }
      if (!cases.length) out(`No failure has been seen in ${min} or more runs.`);
      for (const c of cases) out(`${c.id}  ${c.state.padEnd(5)}  ${c.category}  ${c.runs.length} run(s)  ${c.fingerprint.slice(0, 100)}  (last seen ${c.lastSeen.slice(0, 10)}; ${c.cleanSince} of ${c.runsSince} run(s) since succeeded)`);
      if (cases.length) out(`A case is quiet after ${QUIET_AFTER} successful runs in a row since it was last seen. Quiet is not fixed: these are not replayed against an agent.`);
      return 0;
    }
    if (sub === 'show') { for (const l of renderMetrics(metrics(signals))) out(l); return 0; }
  } catch (err) { out((err as Error).message); return 1; }
  out(RELIABILITY_HELP);
  return 2;
}
