/** The record of a QA run: one folder with `run.json` and, for each case, its evidence (issue 396). */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { alive } from '../runs/store.ts';
import { writeJsonAtomic } from '../state.ts';
import type { Case, CheckKind, Target } from './cases.ts';
import { qaDir } from './plan.ts';

export interface Evidence { /** Where it is, from the run's folder. */ file: string; sha256: string; bytes: number; kind: 'screenshot' | 'screen' | 'video' | 'trace' | 'console' | 'network' | 'log' | 'other'; step?: number }
export interface StepRun { n: number; text: string; state: 'waiting' | 'running' | 'done' | 'failed' | 'not reached'; /** What was on the screen, in words. */ saw?: string; /** What was done, as code the tool gives for it. */ did: string[]; at?: number; /** Carried out from pictures of the screen. */ vision?: boolean }
export interface Judged { text: string; met?: boolean; saw?: string; /** The statement of a script that proves it again. */ proof?: string }
export type CaseState = 'waiting' | 'running' | 'passed' | 'failed' | 'blocked' | 'stopped';
/** Something a tester would tell the team although no expectation names it. */
export const FOUND = ['bug', 'improvement', 'gap'] as const;
export interface Found { type: (typeof FOUND)[number]; title: string; /** What the screen showed. */ saw: string; /** What it should do instead. */ better: string; severity: 'high' | 'medium' | 'low'; /** The step it was seen in. */ step?: number }
export interface CaseRun {
  id: string; name: string; target: Target; project?: string; source?: string; state: CaseState;
  /** Why it failed or could not run. */
  reason?: string;
  steps: StepRun[]; expect: Judged[]; checks: (Judged & { kind: CheckKind })[];
  startedAt?: number; endedAt?: number;
  /** Carried out by an agent, or replayed from a saved script. */
  how?: 'agent' | 'script';
  agent?: { account: string; model?: string };
  /** Addresses the pages asked for that a test may not open. */
  refused?: string[];
  evidence: Evidence[];
  notes: string[];
  found?: Found[];
  /** The finding its failure is counted under. */
  finding?: string;
}
export interface QaRun { id: string; /** What was asked for: `tag:smoke`, a case. */ what: string; startedAt: number; endedAt?: number; pid: number; state: 'running' | 'done' | 'stopped'; trigger: 'by hand' | 'schedule' | 'fix' | 'pull'; /** The pull request it tests. */ pull?: number; /** The environment it ran on; this computer's own app when absent. */ on?: string; cases: CaseRun[] }

export const freshCase = (c: Case): CaseRun => ({
  id: c.id, name: c.name, target: c.target, ...(c.project ? { project: c.project } : {}), ...(c.source ? { source: c.source } : {}), state: 'waiting',
  steps: c.steps.map((text, i) => ({ n: i + 1, text, state: 'waiting', did: [] })), expect: c.expect.map((text) => ({ text })), checks: c.checks.map((x) => ({ kind: x.kind, text: x.value })), evidence: [], notes: [],
});
const KEPT = 50;
export const counts = (r: QaRun): { passed: number; failed: number; blocked: number } => ({ passed: r.cases.filter((c) => c.state === 'passed').length, failed: r.cases.filter((c) => c.state === 'failed').length, blocked: r.cases.filter((c) => c.state === 'blocked' || c.state === 'stopped').length });
export function summary(r: QaRun): string {
  const n = counts(r);
  return `${n.passed} passed, ${n.failed} failed${n.blocked ? `, ${n.blocked} could not run` : ''}`;
}

export class QaRuns {
  readonly dir: string;
  constructor(root: string, home?: string) { this.dir = join(qaDir(root, home), 'runs'); }
  folder(id: string, ...more: string[]): string { if (!/^Q-[\w-]+$/.test(id)) throw new Error(`there is no QA run ${id || '(none given)'}`); return join(this.dir, id, ...more); }

  create(what: string, cases: readonly Case[], trigger: QaRun['trigger'], now: number, on?: string, pull?: number): QaRun {
    const run: QaRun = { id: `Q-${now.toString(36)}${randomBytes(2).toString('hex')}`, what, startedAt: now, pid: process.pid, state: 'running', trigger, ...(on ? { on } : {}), ...(pull ? { pull } : {}), cases: cases.map(freshCase) };
    mkdirSync(this.folder(run.id), { recursive: true, mode: 0o700 });
    this.write(run);
    for (const old of this.ids().slice(KEPT)) rmSync(this.folder(old), { recursive: true, force: true });
    return run;
  }
  write(run: QaRun): void { writeJsonAtomic(this.folder(run.id, 'run.json'), run); }
  private ids(): string[] { return existsSync(this.dir) ? readdirSync(this.dir).filter((n) => n.startsWith('Q-')).sort().reverse() : []; }

  /** A run whose process is gone is over, whatever its record last said. */
  get(id: string): QaRun {
    let r: QaRun;
    try { r = JSON.parse(readFileSync(this.folder(id, 'run.json'), 'utf8')) as QaRun; } catch { throw new Error(`there is no QA run ${id || '(none given)'}; onecrew qa runs lists them`); }
    if (r.state !== 'running' || alive(r.pid)) return r;
    return { ...r, state: 'stopped', cases: r.cases.map((c) => (c.state === 'waiting' || c.state === 'running' ? { ...c, state: 'stopped', reason: 'the run ended before this case did' } : c)) };
  }
  list(): QaRun[] { return this.ids().flatMap((id) => { try { return [this.get(id)]; } catch { return []; } }); }

  // ---- a person's word to a run that is going -----------------------------------------------------------------------
  control(id: string, word: 'pause' | 'go' | 'stop'): void { const r = this.get(id); if (r.state !== 'running') throw new Error(`${id} is over`); if (word === 'go') rmSync(this.folder(id, 'control'), { force: true }); else writeFileSync(this.folder(id, 'control'), word); }
  word(id: string): 'pause' | 'stop' | undefined { try { return readFileSync(this.folder(id, 'control'), 'utf8') as 'pause' | 'stop'; } catch { return undefined; } }
}

const KINDS: [RegExp, Evidence['kind']][] = [[/step-\d+\.(png|jpe?g)$/, 'screenshot'], [/step-\d+\.(ya?ml|txt|json)$/, 'screen'], [/video\.\w+$/, 'video'], [/(^|\/)traces?\//, 'trace'], [/console\./, 'console'], [/network\./, 'network'], [/\.log$/, 'log']];
/** Every file of a case with its hash, so that what a person opens later is what the run saw. */
export function evidenceIn(runDir: string, caseId: string): Evidence[] {
  const base = join(runDir, caseId);
  if (!existsSync(base)) return [];
  return (readdirSync(base, { recursive: true }) as string[]).map((f) => join(base, f)).filter((f) => statSync(f).isFile()).map((f) => {
    const file = relative(runDir, f).replace(/\\/g, '/'), step = /step-(\d+)\./.exec(file)?.[1];
    return { file, sha256: createHash('sha256').update(readFileSync(f)).digest('hex'), bytes: statSync(f).size, kind: KINDS.find(([re]) => re.test(file))?.[1] ?? 'other', ...(step ? { step: Number(step) } : {}) } satisfies Evidence;
  }).sort((a, b) => (a.step ?? 1e9) - (b.step ?? 1e9) || a.file.localeCompare(b.file));
}
